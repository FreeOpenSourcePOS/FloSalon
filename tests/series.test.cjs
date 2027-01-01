// Repeat bookings: docs/design/daily-running.md 2.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { publishWrites } = require('../dist/main/services/live');

let app, asCashier, asMina, mina, ravi;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = () => app.db.getDatabase();
const refused = (res, status, pattern) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  if (pattern) assert.match(res.body.error, pattern);
};

before(async () => {
  app = await startApp();
  const add = async (name, role) => {
    const { staff } = ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role }));
    return [staff.id, ok(await app.call('POST', '/auth/login', { email: `${name}@example.com`, password: `${name}-pass` }, '')).access_token];
  };
  [mina, asMina] = await add('mina', 'stylist');
  [ravi] = await add('ravi', 'stylist');
  [, asCashier] = await add('cash', 'cashier');
  sql().prepare('UPDATE staff SET does_services = 0 WHERE id NOT IN (?, ?)').run(mina, ravi);
});
beforeEach(() => {
  // Clocks go forward on 2027-03-28 and back on 2027-10-31.
  app.db.upsertSettings({ timezone: 'Europe/Berlin', business_day_start_time: '00:00' });
  for (const table of ['visit_events', 'appointment_services', 'time_blocks', 'appointments', 'appointment_series']) {
    sql().prepare(`DELETE FROM ${table}`).run();
  }
});
after(() => app.close());

const line = (staff_id = mina, more = {}) => ({ service_id: 'prod-1', staff_id, duration: 60, ...more });
const MONDAY = '2027-04-05';
const post = (body, as) => app.call('POST', '/appointments', {
  customer_name: 'Tara', starts_at: `${MONDAY}T10:00`, lines: [line()], ...body,
}, as);
const book = async (body) => ok(await post(body)).appointment;
const weekly = (count, more = {}) => ({ every_weeks: 1, count, ...more });
const check = async (body) => ok(await app.call('POST', '/appointments/series/check', body)).dates;
const checkNew = (repeat, body = {}) =>
  check({ booking: { customer_name: 'Tara', starts_at: `${MONDAY}T10:00`, lines: [line()], ...body }, repeat });
const version = (id) => sql().prepare('SELECT version FROM appointments WHERE id = ?').get(id).version;
const put = (id, body) => app.call('PUT', `/appointments/${id}`, { version: version(id), ...body });
const repeat = (id, body, as) => app.call('POST', `/appointments/${id}/repeat`, body, as);
const cancel = (id, body = {}, as) =>
  app.call('POST', `/appointments/${id}/series/cancel`, { version: version(id), reason: 'client_cancelled', ...body }, as);
const list = async (query = 'q=Tara', as) => ok(await app.call('GET', `/appointments?${query}`, undefined, as)).appointments
  .sort((a, b) => (a.local_start ?? '').localeCompare(b.local_start));
const starts = async () => (await list()).map((visit) => visit.local_start);
const seriesOf = async (count, body) => { await book({ repeat: weekly(count), ...body }); return list(); };
/** Everything a request could write here. */
const stored = () => JSON.stringify(['appointments', 'appointment_services', 'appointment_series', 'visit_events']
  .map((table) => sql().prepare(`SELECT * FROM ${table} ORDER BY id`).all()));
const clashed = (res) => {
  refused(res, 409);
  assert.equal(res.body.code, 'series_clash', JSON.stringify(res.body));
  return res.body.dates;
};
const summary = (dates) => dates.map((date) => [date.date, date.outcome]);

test('a booking every 2 weeks keeps its wall time when the clocks change', async () => {
  const body = {
    starts_at: '2027-03-15T10:00', notes: 'Short', repeat: { every_weeks: 2, count: 5 },
    lines: [line(), line(ravi, { service_id: 'prod-5', starts_at: '2027-03-15T11:30' }), line(mina, { after_previous: true })],
  };
  const { appointment, series } = ok(await post(body, asCashier));
  assert.deepEqual([series.changed, series.skipped, series.id], [4, 0, appointment.series.id]);
  assert.deepEqual(appointment.series, { id: series.id, position: 1, total: 5, later: 4 });
  const all = await list();
  assert.deepEqual(all.map((visit) => visit.local_start.slice(0, 16)),
    ['03-15', '03-29', '04-12', '04-26', '05-10'].map((day) => `2027-${day}T10:00`));
  assert.deepEqual(all.map((visit) => visit.starts_at.slice(11, 16)), ['09:00', '08:00', '08:00', '08:00', '08:00']);
  for (const visit of all) {
    assert.deepEqual(visit.lines.map((l) => l.local_start.slice(11)), ['10:00', '11:30', '12:30']);
    assert.deepEqual([visit.notes, visit.version, visit.business_date], ['Short', 1, visit.local_start.slice(0, 10)]);
  }
  assert.deepEqual(all.map((visit) => visit.series.position), [1, 2, 3, 4, 5]);
  const { events } = ok(await app.call('GET', `/appointments/${all[3].id}/events`));
  assert.deepEqual(events.map((event) => [event.type, event.data.after.series_id]), [['created', series.id]]);
});

test('a visit after midnight belongs to the business day before, and a time the clocks skip is blocked', async () => {
  app.db.upsertSettings({ business_day_start_time: '05:00' });
  const night = { starts_at: '2027-03-14T02:30', book_anyway: true };
  const dates = await checkNew(weekly(4), night);
  assert.deepEqual(dates.map(({ date, local_start, outcome }) => [date, local_start, outcome]), [
    ['2027-03-20', '2027-03-21T02:30', 'warn'], ['2027-03-27', '2027-03-28T02:30', 'blocked'], ['2027-04-03', '2027-04-04T02:30', 'warn'],
  ]);
  assert.equal(dates[1].clashes[0].type, 'time_skipped');
  const book_anyway = ['2027-03-20', '2027-03-27', '2027-04-03'];
  clashed(await post({ ...night, repeat: weekly(4, { book_anyway }) }));
  ok(await post({ ...night, repeat: weekly(4, { book_anyway, skip: ['2027-03-27'] }) }));
  const all = await list();
  assert.deepEqual(all.map((visit) => visit.business_date), ['2027-03-13', '2027-03-20', '2027-04-03']);

  // Moving from after midnight to the evening of the same business day is no change of day.
  const following = { book_anyway: ['2027-04-03'] };
  ok(await put(all[1].id, { starts_at: '2027-03-20T19:30', following }));
  assert.deepEqual(await starts(), ['2027-03-14T02:30', '2027-03-20T19:30', '2027-04-03T19:30']);
});

test('nothing is saved when one date clashes, and skip and book_anyway settle it', async () => {
  await book({ customer_name: 'Lena', starts_at: '2027-04-19T10:30' });
  const before = stored();
  const expected = [['2027-04-12', 'free'], ['2027-04-19', 'warn'], ['2027-04-26', 'free']];
  const dates = await checkNew(weekly(4));
  assert.deepEqual(summary(dates), expected);
  assert.deepEqual(dates[1].clashes.map((clash) => [clash.type, clash.index]), [['staff_busy', 0]]);
  assert.deepEqual([dates[0].appointment_id, dates[0].nobody_free, dates[0].staff_names], [null, false, ['mina']]);
  const strip = (rows) => rows.map(({ clashes, ...date }) => ({ ...date, clashes: clashes.map(({ line: _line, ...clash }) => clash) }));
  assert.deepEqual(strip(clashed(await post({ repeat: weekly(4) }))), strip(dates));
  // Answers for other dates cover nothing, and the book_anyway of the booking is for the first visit alone.
  clashed(await post({ book_anyway: true, repeat: weekly(4, { skip: ['2027-04-20'], book_anyway: ['2027-04-12'] }) }));
  assert.equal(stored(), before);

  const skipped = ok(await post({ repeat: weekly(4, { skip: ['2027-04-19'] }) }));
  assert.deepEqual([skipped.series.changed, skipped.series.skipped], [2, 1]);
  assert.deepEqual(await starts(), ['2027-04-05T10:00', '2027-04-12T10:00', '2027-04-26T10:00']);

  const other = { starts_at: '2027-04-12T11:00', customer_name: 'Tara B' };
  ok(await post({ ...other, repeat: weekly(2, { book_anyway: ['2027-04-19'] }) }));
  const over = (await list('q=Tara B'))[1];
  const { events } = ok(await app.call('GET', `/appointments/${over.id}/events`));
  assert.deepEqual(events.map((event) => event.type), ['created', 'book_anyway']);
});

test('blocked dates are only ever left out', async () => {
  ok(await app.call('POST', '/schedule/blocks', { kind: 'leave', staff_id: mina, date: '2027-04-12' }));
  const dates = await checkNew(weekly(3));
  assert.deepEqual(summary(dates), [['2027-04-12', 'blocked'], ['2027-04-19', 'free']]);
  assert.equal(dates[0].clashes[0].severity, 'override');
  clashed(await post({ override: { reason: 'Agreed' }, repeat: weekly(3, { book_anyway: ['2027-04-12'] }) }));
  assert.deepEqual(await list(), []);
  ok(await post({ repeat: weekly(3, { skip: ['2027-04-12'], book_anyway: ['2027-04-12'] }) }));
  assert.deepEqual(await starts(), ['2027-04-05T10:00', '2027-04-19T10:00']);
});

test('"any" is picked anew for each date, and nobody free blocks a date', async () => {
  await book({ customer_name: 'Lena', starts_at: '2027-04-12T10:00' });
  for (const staff of [mina, ravi]) await book({ customer_name: 'Lena', starts_at: '2027-04-19T10:00', lines: [line(staff)] });
  const any = { lines: [line('any')] };
  const dates = await checkNew(weekly(3), any);
  assert.deepEqual(dates.map((date) => [date.outcome, date.nobody_free, date.staff_names]),
    [['free', false, ['ravi']], ['blocked', true, [null]]]);
  clashed(await post({ ...any, repeat: weekly(3, { book_anyway: ['2027-04-19'] }) }));
  ok(await post({ ...any, repeat: weekly(3, { skip: ['2027-04-19'] }) }));
  assert.deepEqual((await list()).map((visit) => [visit.lines[0].staff_name, visit.lines[0].requested]), [['mina', false], ['ravi', false]]);
});

test('a first visit is judged as before, and one without any copies is no series', async () => {
  await book({ customer_name: 'Lena' });
  const res = await post({ repeat: weekly(3) });
  refused(res, 409);
  assert.equal(res.body.code, 'clash');
  assert.deepEqual(await list(), []);
  const alone = ok(await post({ book_anyway: true, repeat: weekly(3, { skip: ['2027-04-12', '2027-04-19'] }) }));
  assert.deepEqual([alone.series, alone.appointment.series], [null, null]);
  assert.equal(sql().prepare('SELECT COUNT(*) AS n FROM appointment_series').get().n, 0);
  refused(await repeat(alone.appointment.id, weekly(2, { skip: ['2027-04-12'] })), 400, /at least one date/);
});

test('a saved visit is repeated as it is, at the prices of today, and joins its own series later', async (t) => {
  const source = await book({
    notes: 'Only today',
    lines: [line(mina, { duration: 50, cleanup: 5 }), line('any', { service_id: 'prod-5', starts_at: '2027-04-05T11:15', duration: 20 })],
  });
  assert.equal(source.lines[1].staff_name, 'ravi');
  const { price } = source.lines[0];
  sql().prepare("UPDATE products SET price = price + 50 WHERE id = 'prod-1'").run();
  t.after(() => sql().prepare("UPDATE products SET price = price - 50 WHERE id = 'prod-1'").run());
  await book({ customer_name: 'Lena', starts_at: '2027-04-19T11:00', lines: [line(ravi)] });

  const request = { every_weeks: 2, count: 3 };
  const before = stored();
  const dates = await check({ id: source.id, repeat: request });
  assert.deepEqual(dates.map((date) => [date.date, date.outcome, date.staff_names]),
    [['2027-04-19', 'free', ['mina', 'mina']], ['2027-05-03', 'free', ['mina', 'ravi']]]);
  assert.equal(stored(), before);

  const made = ok(await repeat(source.id, request));
  assert.deepEqual([made.series.changed, made.appointment.version, made.appointment.series.total], [2, 2, 3]);
  const [, second] = await list();
  assert.deepEqual([second.notes, second.version], [null, 1]);
  assert.deepEqual(second.lines.map((l) => [l.local_start, l.duration, l.cleanup, l.requested]),
    [['2027-04-19T10:00', 50, 5, true], ['2027-04-19T11:15', 20, 0, false]]);
  assert.equal(second.lines[0].price, price + 50);
  const { events } = ok(await app.call('GET', `/appointments/${source.id}/events`));
  assert.deepEqual([events[1].type, events[1].data.before.series_id, events[1].data.after.series_id], ['changed', null, made.series.id]);

  // From any visit of the series the copies follow its last one, which here was moved to a Wednesday.
  const last = (await list())[2];
  ok(await put(last.id, { starts_at: '2027-05-05T15:00' }));
  const joined = ok(await repeat(source.id, weekly(3)));
  assert.equal(joined.series.id, made.series.id);
  assert.deepEqual(await starts(), [
    '2027-04-05T10:00', '2027-04-19T10:00', '2027-05-05T15:00', '2027-05-10T10:00', '2027-05-17T10:00',
  ]);
  assert.deepEqual([joined.appointment.version, joined.appointment.series.total], [2, 5]);
});

test('an old visit is repeated from now on, in its own rhythm', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const day = (ahead) => new Date(Date.parse(today) + ahead * 86_400_000).toISOString().slice(0, 10);
  const old = await book({ starts_at: `${day(-31)}T10:00` });
  const dates = await check({ id: old.id, repeat: { every_weeks: 2, count: 4 } });
  assert.deepEqual(dates.map((date) => date.date), [day(11), day(25), day(39)]);
});

test('added visits count towards the limit of a series', async () => {
  const first = (await book({ repeat: weekly(24) }));
  refused(await repeat(first.id, weekly(4)), 400, /at most 26/);
  assert.equal(ok(await repeat(first.id, weekly(3))).appointment.series.total, 26);
  refused(await repeat(first.id, weekly(2)), 400, /at most 26/);
});

test('cancelled visits, no-shows and groups are not repeated', async () => {
  const first = await book();
  const guest = await book({ customer_name: 'Nia', lines: [line(ravi)], group_with: first.id });
  refused(await repeat(first.id, weekly(2)), 409, /group/);
  refused(await repeat(guest.id, weekly(2)), 409, /group/);
  refused(await post({ starts_at: `${MONDAY}T12:00`, group_with: first.id, repeat: weekly(2) }), 400, /group/);
  const gone = await book({ starts_at: `${MONDAY}T14:00` });
  for (const status of ['cancelled', 'no_show']) {
    sql().prepare('UPDATE appointments SET status = ? WHERE id = ?').run(status, gone.id);
    refused(await repeat(gone.id, weekly(2)), 409, /cannot be repeated/);
  }
  refused(await repeat('none', weekly(2)), 404);
});

test('a series moves by a day or by weeks without clashing with itself', async () => {
  const all = await seriesOf(5);
  const move = async (visit, starts_at) => {
    const body = { version: version(visit.id), starts_at, following: {} };
    const own = ok(await app.call('POST', '/appointments/check', { id: visit.id, ...body }));
    assert.deepEqual(own.clashes, []);
    assert.ok((await check({ id: visit.id, booking: body, following: {} })).every((date) => date.outcome === 'free'));
    return ok(await put(visit.id, body));
  };
  // By half an hour and a day, from the second one on.
  const day = await move(all[1], '2027-04-13T10:30');
  assert.deepEqual([day.series.changed, day.appointment.series.later], [3, 3]);
  assert.deepEqual(await starts(), ['2027-04-05T10:00', '2027-04-13T10:30', '2027-04-20T10:30', '2027-04-27T10:30', '2027-05-04T10:30']);
  // A week on, each lands where the next one was; then two weeks back.
  await move(all[1], '2027-04-20T10:30');
  assert.deepEqual((await starts()).slice(1), ['2027-04-20T10:30', '2027-04-27T10:30', '2027-05-04T10:30', '2027-05-11T10:30']);
  await move(all[1], '2027-04-06T10:30');
  assert.deepEqual((await starts()).slice(1), ['2027-04-06T10:30', '2027-04-13T10:30', '2027-04-20T10:30', '2027-04-27T10:30']);
  assert.deepEqual((await list()).map((visit) => visit.id), all.map((visit) => visit.id));
  const { events } = ok(await app.call('GET', `/appointments/${all[4].id}/events`));
  assert.deepEqual(events.map((event) => event.type), ['created', 'moved', 'moved', 'moved']);
});

test('a visit that is left out of a move stays, and is in the way of the others', async () => {
  const all = await seriesOf(4);
  const body = { starts_at: '2027-04-12T10:00' };
  const dates = (following) => check({ id: all[0].id, booking: body, following });
  // The second one stays, so the first cannot take its place without a warning.
  const skip = { skip: ['2027-04-19'] };
  refused(await put(all[0].id, { ...body, following: skip }), 409);
  // The fourth stays, and the third would land on it.
  const last = { skip: ['2027-05-03'] };
  assert.deepEqual(summary(await dates(last)), [['2027-04-19', 'free'], ['2027-04-26', 'warn'], ['2027-05-03', 'free']]);
  const before = stored();
  clashed(await put(all[0].id, { ...body, following: last }));
  assert.equal(stored(), before);
  const done = ok(await put(all[0].id, { ...body, following: { ...last, book_anyway: ['2027-04-26'] } }));
  assert.deepEqual([done.series.changed, done.series.skipped], [2, 1]);
  assert.deepEqual(await starts(), ['2027-04-12T10:00', '2027-04-19T10:00', '2027-04-26T10:00', '2027-04-26T10:00']);
});

test('another person and one more service for later ones keep the lines that stay', async () => {
  const all = await seriesOf(4);
  // The third has another service at the first place.
  ok(await put(all[2].id, { lines: [{ service_id: 'prod-2', staff_id: mina, duration: 30 }] }));
  const before = await list();
  const result = ok(await put(all[1].id, {
    starts_at: '2027-04-12T10:00',
    lines: [{ id: all[1].lines[0].id, staff_id: ravi, duration: 45 }, line(mina, { service_id: 'prod-5', duration: 20, after_previous: true })],
    following: {},
  }));
  assert.equal(result.series.changed, 2);
  const now = await list();
  for (const visit of now.slice(1)) {
    assert.deepEqual(visit.lines.map((l) => [l.service_id, l.staff_id, l.duration, l.local_start.slice(11)]),
      [['prod-1', ravi, 45, '10:00'], ['prod-5', mina, 20, '10:45']], visit.local_start);
  }
  assert.deepEqual([1, 2, 3].map((i) => now[i].lines[0].id === before[i].lines[0].id), [true, false, true]);
  assert.deepEqual(now[0], { ...before[0], series: { ...before[0].series } });
});

test('someone picked for "any" stays their own on each date unless the person changes', async () => {
  await book({ customer_name: 'Lena', starts_at: '2027-04-12T10:00' });
  const all = await seriesOf(3, { lines: [line('any')] });
  const names = async () => (await list()).map((visit) => visit.lines[0].staff_name);
  assert.deepEqual(await names(), ['mina', 'ravi', 'mina']);
  // The form sends the person even when only the time changed.
  const lines = [{ id: all[0].lines[0].id, staff_id: mina, starts_at: `${MONDAY}T12:00` }];
  ok(await put(all[0].id, { starts_at: `${MONDAY}T12:00`, lines, following: {} }));
  assert.deepEqual(await names(), ['mina', 'ravi', 'mina']);
  assert.deepEqual((await starts()).map((at) => at.slice(11)), ['12:00', '12:00', '12:00']);
  ok(await put(all[0].id, { lines: [{ id: all[0].lines[0].id, staff_id: ravi }], following: {} }));
  assert.deepEqual(await names(), ['ravi', 'ravi', 'ravi']);
});

test('notes follow only when they changed, and the client never does', async () => {
  const all = await seriesOf(3, { notes: 'Old' });
  ok(await put(all[2].id, { notes: 'Own', starts_at: '2027-04-19T15:00' }));
  ok(await put(all[0].id, { notes: 'Old', starts_at: `${MONDAY}T11:00`, following: {} }));
  assert.deepEqual((await list()).map((visit) => [visit.notes, visit.local_start.slice(11)]), [['Old', '11:00'], ['Old', '11:00'], ['Own', '11:00']]);
  // Without a time or lines nothing moves.
  ok(await put(all[2].id, { starts_at: '2027-04-19T15:00' }));
  ok(await put(all[0].id, { notes: 'New', customer_name: 'Tara', following: {} }));
  assert.deepEqual((await list()).map((visit) => [visit.notes, visit.local_start.slice(11)]), [['New', '11:00'], ['New', '11:00'], ['New', '15:00']]);
  refused(await put(all[0].id, { customer_name: 'Nia', following: {} }), 400, /client/);
  refused(await put(all[0].id, { following: true }), 400);
  const single = await book({ starts_at: `${MONDAY}T16:00` });
  refused(await put(single.id, { notes: 'x', following: {} }), 409, /not part of a series/);
});

test('started, ticketed, cancelled and earlier visits are left alone', async () => {
  const all = await seriesOf(7);
  sql().prepare("UPDATE appointments SET status = 'in_service' WHERE id = ?").run(all[2].id);
  sql().prepare("UPDATE appointment_services SET status = 'in_progress', started_at = starts_at WHERE appointment_id = ?").run(all[2].id);
  const { order } = ok(await app.call('POST', '/orders', { items: [{ product_id: 'prod-1' }] }));
  sql().prepare('UPDATE appointments SET order_id = ? WHERE id = ?').run(order.id, all[3].id);
  ok(await app.call('PATCH', `/appointments/${all[4].id}/status`, { status: 'cancelled', reason: 'client_cancelled', version: 1 }));
  const places = (await list()).map(({ series: { position, total, later } }) => [position, total, later]);
  assert.deepEqual(places, [[1, 6, 3], [2, 6, 2], [3, 6, 2], [4, 6, 2], [0, 6, 2], [5, 6, 1], [6, 6, 0]]);

  const alone = [0, 2, 3, 4];
  const before = await list();
  const moved = ok(await put(all[1].id, { starts_at: '2027-04-12T12:00', following: {} }));
  assert.equal(moved.series.changed, 2);
  const cancelled = ok(await cancel(all[1].id, { reason: 'other', note: 'Moved away' }));
  assert.deepEqual([cancelled.series.changed, cancelled.appointment.visit_status], [2, 'cancelled']);
  const now = await list();
  for (const index of alone) {
    assert.deepEqual([now[index].version, now[index].local_start, now[index].visit_status],
      [before[index].version, before[index].local_start, before[index].visit_status], String(index));
  }
  assert.deepEqual([1, 5, 6].map((index) => [now[index].local_start.slice(11), now[index].visit_status, now[index].cancel_reason]),
    Array(3).fill(['12:00', 'cancelled', 'other']));
  const { events } = ok(await app.call('GET', `/appointments/${all[6].id}/events`));
  const last = events[events.length - 1];
  assert.deepEqual([last.type, last.data.note, last.data.after.series_id], ['status', 'Moved away', all[0].series.id]);
});

test('cancelling is refused as a whole, and a stale version changes nothing', async () => {
  const all = await seriesOf(3);
  ok(await put(all[0].id, { notes: 'x' }));
  const before = stored();
  for (const res of [
    await cancel(all[0].id, { version: 1 }), await put(all[0].id, { version: 1, starts_at: `${MONDAY}T12:00`, following: {} }),
  ]) {
    refused(res, 409);
    assert.deepEqual([res.body.code, res.body.current.version], ['stale', 2]);
  }
  refused(await cancel(all[0].id, { reason: undefined }), 400, /reason/);
  refused(await cancel(all[0].id, { reason: 'other' }), 400, /note/);
  assert.equal(stored(), before);
});

test('the limits of a series are checked', async () => {
  const visit = await book();
  const before = stored();
  for (const [bad, pattern] of [
    [{ every_weeks: 0, count: 3 }, /1 to 26 weeks/], [{ every_weeks: 27, count: 3 }, /weeks/], [{ every_weeks: 1.5, count: 3 }, /weeks/],
    [{ every_weeks: '1', count: 3 }, /weeks/], [{ every_weeks: 1, count: 1 }, /2 to 26/], [{ every_weeks: 1, count: 27 }, /26/],
    [{ every_weeks: 1 }, /2 to 26/], [weekly(2, { skip: '2027-04-12' }), /skip/], [weekly(2, { book_anyway: [1] }), /book_anyway/],
  ]) {
    refused(await post({ starts_at: `${MONDAY}T12:00`, repeat: bad }), 400, pattern);
    refused(await repeat(visit.id, bad), 400, pattern);
    refused(await app.call('POST', '/appointments/series/check', { id: visit.id, repeat: bad }), 400, pattern);
  }
  refused(await post({ starts_at: '2090-04-05T10:00', repeat: weekly(2) }), 400, /2 years/);
  for (const bad of [true, [], 'x']) refused(await post({ starts_at: `${MONDAY}T12:00`, repeat: bad }), 400);
  for (const booking of [undefined, {}, { starts_at: '2027-02-30T10:00', lines: [line()] }, { starts_at: `${MONDAY}T10:00` }]) {
    refused(await app.call('POST', '/appointments/series/check', { booking, repeat: weekly(2) }), 400);
  }
  refused(await app.call('POST', '/appointments/series/check', {}), 400);
  assert.equal(stored(), before);
});

test('the desk repeats, and a stylist neither may nor sees the series', async () => {
  const all = await seriesOf(3);
  const before = stored();
  refused(await app.call('POST', '/appointments/series/check', { id: all[0].id, repeat: weekly(2) }, asMina), 403);
  refused(await repeat(all[0].id, weekly(2), asMina), 403);
  refused(await cancel(all[0].id, {}, asMina), 403);
  assert.equal(stored(), before);
  const [own] = await list(`start_date=${MONDAY}`, asMina);
  assert.equal(own.id, all[0].id);
  assert.ok(!('series' in own) && !JSON.stringify(own).includes(all[0].series.id));
  ok(await cancel(all[0].id, {}, asCashier));
});

test('a check publishes nothing, and every change does', () => {
  const publishes = (method, path) => {
    let listening = false;
    publishWrites({ method, path }, { on: () => { listening = true; } }, () => {});
    return listening;
  };
  assert.equal(publishes('POST', '/api/appointments/series/check'), false);
  for (const path of ['/x/repeat', '/x/series/cancel', '']) assert.equal(publishes('POST', `/api/appointments${path}`), true, path);
});

test('26 dates in a full calendar are checked well within a second, without writing', async (t) => {
  const db = sql();
  const visit = db.prepare(`INSERT INTO appointments (id, customer_name, starts_at, duration_minutes, business_date, status, created_at, updated_at)
    VALUES (?, 'Busy', ?, 30, ?, 'booked', ?, ?)`);
  const work = db.prepare(`INSERT INTO appointment_services (id, appointment_id, sort_order, product_id, name, price, service_minutes, staff_id,
    requested, starts_at, duration, processing, finishing, cleanup, status) VALUES (?, ?, 0, 'prod-1', 'Haircut', 1, 30, ?, 1, ?, 30, 0, 0, 0, 'pending')`);
  // 40 visits on each of the 25 Mondays to come, from 11:00 on.
  app.db.withTxn(() => {
    for (let n = 0; n < 1000; n++) {
      const date = new Date(Date.parse(MONDAY) + 7 * 86_400_000 * (1 + n % 25)).toISOString().slice(0, 10);
      const at = new Date(Date.parse(`${date}T09:00:00Z`) + Math.floor(n / 50) * 30 * 60_000).toISOString();
      visit.run(`busy-${n}`, at, date, at, at);
      work.run(`line-${n}`, `busy-${n}`, Math.floor(n / 25) % 2 ? mina : ravi, at);
    }
  });
  const timed = async (name, call) => {
    const start = performance.now();
    const result = await call();
    const ms = Math.round(performance.now() - start);
    t.diagnostic(`${name}: ${ms} ms`);
    assert.ok(ms < 1500, `${name} took ${ms} ms`);
    return result;
  };
  const before = stored();
  const dates = await timed('check of a new series', () => checkNew(weekly(26), { lines: [line('any'), line('any')] }));
  assert.equal(dates.length, 25);
  const book_anyway = dates.map((date) => date.date);
  assert.equal(stored(), before);
  const { appointment } = await timed('save', async () => ok(await post({ repeat: weekly(26, { book_anyway }) })));
  const body = { starts_at: `${MONDAY}T10:30`, lines: [{ id: appointment.lines[0].id }] };
  await timed('check of a changed series', () => check({ id: appointment.id, booking: body, following: {} }));
  assert.equal((await list(`start_date=${MONDAY}`))[0].local_start, `${MONDAY}T10:00`);
});
