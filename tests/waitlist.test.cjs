// The waitlist (docs/design/daily-running.md 3): entries, booking one, openings and matches.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app, mina, ravi, today;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const DAY = 86_400_000;
const day = (ahead) => new Date(Date.parse(today) + ahead * DAY).toISOString().slice(0, 10);
/** Asia/Kolkata has no daylight saving. */
const at = (date, time) => new Date(`${date}T${time}:00+05:30`).toISOString();
const add = (body) => app.call('POST', '/waitlist', {
  customer_name: 'Wait', service_ids: ['prod-1'], staff_id: null, date_from: day(10), date_to: day(12), ...body,
});
const entry = async (body) => ok(await add(body)).entry;
const put = (id, body) => app.call('PUT', `/waitlist/${id}`, body);
const openings = async (id) => ok(await app.call('GET', `/waitlist/${id}/openings`)).openings;
const book = (body) => app.call('POST', '/appointments', {
  customer_name: 'Taken', starts_at: `${day(10)}T10:00`, lines: [{ service_id: 'prod-1', staff_id: mina, duration: 60 }], ...body,
});
const list = async () => ok(await app.call('GET', '/waitlist')).entries;

before(async () => {
  app = await startApp();
  today = ok(await app.call('GET', '/waitlist')).today;
  const person = async (name) => ok(await app.call('POST', '/staff', {
    name, email: `${name}@example.com`, password: `${name}-pass`, role: 'stylist',
  })).staff.id;
  mina = await person('mina');
  ravi = await person('ravi');
  // The owner takes no clients here.
  sql('UPDATE staff SET does_services = 0 WHERE id NOT IN (?, ?)').run(mina, ravi);
  sql("UPDATE products SET service_duration_minutes = 30, processing_minutes = 0, finishing_minutes = 0, cleanup_minutes = 0 WHERE id = 'prod-1'").run();
});
after(() => app.close());

test('what an entry may hold', async () => {
  for (const bad of [
    { customer_name: ' ' }, { customer_id: 'nobody' }, { service_ids: [] }, { service_ids: Array(11).fill('prod-1') },
    { service_ids: ['none'] }, { service_ids: 'prod-1' }, { staff_id: 'nobody' }, { date_from: '2027-02-30' },
    { date_from: day(12), date_to: day(10) }, { date_from: day(-3), date_to: day(-1) }, { date_to: day(181) },
    { time_from: '10:00' }, { time_from: '22:00', time_to: '02:00' }, { time_from: '9:00', time_to: '10:00' }, { note: 5 },
  ]) assert.equal((await add(bad)).status, 400, JSON.stringify(bad));
  sql("UPDATE products SET kind = 'retail' WHERE id = 'prod-2'").run();
  assert.equal((await add({ service_ids: ['prod-2'] })).status, 400);
  sql("UPDATE products SET kind = 'service' WHERE id = 'prod-2'").run();
});

test('an entry is made, changed, closed and reopened', async () => {
  const { customer } = ok(await app.call('POST', '/customers', { name: 'Nia', phone: '98765 40001' }));
  const made = await entry({ customer_id: customer.id, service_ids: ['prod-1', 'prod-3'], note: ' soon ', staff_id: mina });
  assert.deepEqual([made.customer_name, made.customer_phone, made.note, made.status, made.passed, made.staff_name, made.version],
    ['Nia', '+919876540001', 'soon', 'waiting', false, 'mina', 1]);

  const changed = ok(await put(made.id, { version: 1, time_from: '10:00', time_to: '12:00' })).entry;
  assert.deepEqual([changed.version, changed.time_from, changed.note, changed.services.length], [2, '10:00', 'soon', 2]);
  const stale = await put(made.id, { version: 1, note: 'x' });
  assert.deepEqual([stale.status, stale.body.code, stale.body.current.version], [409, 'stale', 2]);

  // A service deleted later stays, marked, and does not stop other changes.
  sql("UPDATE products SET deleted_at = '2027-01-01' WHERE id = 'prod-3'").run();
  const kept = ok(await put(made.id, { version: 2, note: 'later' })).entry;
  assert.deepEqual(kept.services.map((service) => service.available), [true, false]);
  assert.equal((await app.call('GET', `/waitlist/${made.id}/openings`)).status, 409);
  sql("UPDATE products SET deleted_at = NULL WHERE id = 'prod-3'").run();

  assert.equal((await app.call('POST', `/waitlist/${made.id}/close`, { version: 1 })).status, 409);
  const closed = ok(await app.call('POST', `/waitlist/${made.id}/close`, { version: 3 })).entry;
  assert.equal(closed.status, 'closed');
  assert.equal((await put(made.id, { version: 4, note: 'x' })).status, 409);
  assert.equal((await app.call('GET', `/waitlist/${made.id}/openings`)).status, 409);
  assert.equal((await app.call('POST', '/reminders/messages', { kind: 'waitlist', how: 'whatsapp', waitlist_id: made.id })).status, 409);
  // Reopened after its last day, it is answered as passed and can then be extended.
  sql('UPDATE waitlist SET date_from = ?, date_to = ? WHERE id = ?').run(day(-5), day(-2), made.id);
  const reopened = ok(await app.call('POST', `/waitlist/${made.id}/reopen`, { version: 4 })).entry;
  assert.deepEqual([reopened.status, reopened.passed], ['waiting', true]);
  assert.deepEqual(await openings(made.id), []);
  assert.equal(ok(await put(made.id, { version: 5, date_to: day(5), date_from: day(1) })).entry.passed, false);

  const offer = ok(await app.call('POST', '/reminders/messages', {
    kind: 'waitlist', how: 'whatsapp', waitlist_id: made.id, for_start: at(day(2), '10:00'),
  })).message;
  assert.equal(offer.for_start, at(day(2), '10:00'));
  assert.equal((await list()).find((row) => row.id === made.id).message.id, offer.id);
  assert.equal((await app.call('POST', '/reminders/messages', { kind: 'waitlist', how: 'other', waitlist_id: made.id, for_start: 'soon' })).status, 400);

  // Waiting ones oldest first; old closed ones drop out.
  const newer = await entry({});
  const waiting = (await list()).filter((row) => row.status === 'waiting').map((row) => row.id);
  assert.ok(waiting.indexOf(made.id) < waiting.indexOf(newer.id));
  ok(await app.call('POST', `/waitlist/${newer.id}/close`, { version: 1 }));
  assert.ok((await list()).some((row) => row.id === newer.id));
  sql('UPDATE waitlist SET updated_at = ? WHERE id = ?').run(`${day(-20)}T00:00:00.000Z`, newer.id);
  assert.ok(!(await list()).some((row) => row.id === newer.id));
});

test('only one of two people can book an entry', async () => {
  const wanted = await entry({});
  const tries = await Promise.all([10, 11].map((hour) => book({
    waitlist_id: wanted.id, starts_at: `${day(20)}T${hour}:00`,
  })));
  assert.deepEqual(tries.map((res) => res.status).sort(), [201, 409]);
  const lost = tries.find((res) => res.status === 409);
  assert.equal(lost.body.code, 'waitlist_taken');
  assert.equal(sql('SELECT COUNT(*) AS n FROM appointments WHERE business_date = ?').get(day(20)).n, 1);
  const { appointment } = tries.find((res) => res.status === 201).body;
  const booked = (await list()).find((row) => row.id === wanted.id);
  assert.deepEqual([booked.status, booked.appointment_id], ['booked', appointment.id]);
  assert.equal((await app.call('POST', `/waitlist/${wanted.id}/close`, { version: booked.version })).status, 409);

  const linked = (await list()).find((row) => row.id === wanted.id);
  assert.equal(linked.can_reopen, false);
  assert.equal((await app.call('POST', `/waitlist/${wanted.id}/reopen`, { version: linked.version })).status, 409);
  assert.equal((await list()).find((row) => row.id === wanted.id).appointment_id, appointment.id);
  // Ignored when a visit is changed, and it stays booked when the visit is cancelled, but may be reopened then.
  const other = await entry({});
  ok(await app.call('PUT', `/appointments/${appointment.id}`, { version: 1, notes: 'x', waitlist_id: other.id }));
  assert.equal((await list()).find((row) => row.id === other.id).status, 'waiting');
  ok(await app.call('PATCH', `/appointments/${appointment.id}/status`, { status: 'cancelled', reason: 'client_cancelled', version: 2 }));
  const after = (await list()).find((row) => row.id === wanted.id);
  assert.deepEqual([after.status, after.can_reopen], ['booked', true]);
  assert.equal(ok(await app.call('POST', `/waitlist/${wanted.id}/reopen`, { version: after.version })).entry.status, 'waiting');
});

test('openings keep to the dates, times, person and leave', async () => {
  ok(await book({}));
  const first = await entry({ staff_id: mina, time_from: '10:00', time_to: '11:30' });
  const found = await openings(first.id);
  assert.deepEqual(found.map((open) => open.local_start), [
    `${day(10)}T11:00`, `${day(11)}T10:00`, `${day(11)}T11:00`, `${day(12)}T10:00`, `${day(12)}T11:00`,
  ]);
  assert.deepEqual([found[0].starts_at, found[0].business_date, found[0].staff_names], [at(day(10), '11:00'), day(10), ['mina']]);

  ok(await app.call('POST', '/schedule/blocks', { kind: 'leave', staff_id: mina, date: day(11) }));
  const leave = await openings(first.id);
  assert.deepEqual([...new Set(leave.map((open) => open.business_date))], [day(10), day(12)]);

  // Anyone: the other person is free at ten.
  const any = await entry({ time_from: '10:00', time_to: '10:00' });
  assert.deepEqual((await openings(any.id)).map((open) => [open.local_start, open.staff_names]), [
    [`${day(10)}T10:00`, ['ravi']], [`${day(11)}T10:00`, ['ravi']], [`${day(12)}T10:00`, ['mina']],
  ]);

  // Several services follow one another, and must end within opening hours.
  const late = await entry({ staff_id: ravi, service_ids: ['prod-1', 'prod-1'], time_from: '20:00', time_to: '21:00', date_to: day(10) });
  assert.deepEqual((await openings(late.id)).map((open) => [open.local_start.slice(11), open.staff_names]),
    [['20:00', ['ravi', 'ravi']]]);
});

test('openings today start from now', async () => {
  const now = await entry({ date_from: today, date_to: day(3) });
  for (const open of await openings(now.id)) assert.ok(Date.parse(open.starts_at) >= Date.now() - 1000, open.starts_at);
});

test('who fits a time that came free', async () => {
  sql('UPDATE waitlist SET status = ?').run('closed');
  const anyone = await entry({});
  const wantsMina = await entry({ staff_id: mina });
  const wantsRavi = await entry({ staff_id: ravi });
  const long = await entry({ service_ids: ['prod-1', 'prod-1', 'prod-1'] });
  const afternoon = await entry({ time_from: '14:00', time_to: '16:00' });
  await entry({ date_from: day(13), date_to: day(14) });
  const match = async (time, minutes, staff) => ok(await app.call('GET',
    `/waitlist/matches?starts_at=${at(day(10), time)}&minutes=${minutes}${staff ? `&staff_id=${staff}` : ''}`)).entries.map((row) => row.id);

  assert.deepEqual(await match('10:00', 60, mina), [anyone.id, wantsMina.id]);
  assert.deepEqual(await match('10:00', 60), [anyone.id, wantsMina.id, wantsRavi.id]);
  assert.deepEqual(await match('10:00', 90, mina), [anyone.id, wantsMina.id, long.id]);
  assert.deepEqual(await match('10:00', 29, mina), []);
  // Their times start inside the freed time, with enough of it left.
  assert.deepEqual(await match('13:00', 90, mina), [anyone.id, wantsMina.id, long.id, afternoon.id]);
  assert.deepEqual(await match('13:00', 80, mina), [anyone.id, wantsMina.id]);
  assert.deepEqual(await match('17:00', 30, ravi), [anyone.id, wantsRavi.id]);
  // The person's own length counts.
  sql('INSERT OR REPLACE INTO staff_services (staff_id, product_id, offered, duration_minutes) VALUES (?, ?, 1, 45)').run(mina, 'prod-1');
  assert.deepEqual(await match('10:00', 30, mina), []);
  sql('DELETE FROM staff_services').run();
  // Nobody is offered the time of someone who does not do the service.
  sql('INSERT INTO staff_services (staff_id, product_id, offered) VALUES (?, ?, 0)').run(mina, 'prod-1');
  assert.deepEqual(await match('10:00', 60, mina), []);
  // Without a person, the wanted one must do it, or somebody for those who want anyone.
  assert.deepEqual(await match('10:00', 60), [anyone.id, wantsRavi.id]);
  sql('INSERT INTO staff_services (staff_id, product_id, offered) VALUES (?, ?, 0)').run(ravi, 'prod-1');
  assert.deepEqual(await match('10:00', 60), []);
  sql('DELETE FROM staff_services').run();
  assert.deepEqual(await match('10:00', 60, 'nobody'), []);
  // A start that has passed counts from now.
  assert.deepEqual(ok(await app.call('GET', `/waitlist/matches?starts_at=${at(day(-1), '10:00')}&minutes=60`)).entries, []);
  for (const query of ['minutes=30', `starts_at=${at(day(10), '10:00')}`, `starts_at=${day(10)}T10:00&minutes=30`,
    `starts_at=${at(day(10), '10:00')}&minutes=0`]) {
    assert.equal((await app.call('GET', `/waitlist/matches?${query}`)).status, 400, query);
  }
});

test('a full month is answered quickly', async () => {
  sql('DELETE FROM time_blocks').run();
  const insert = sql(`INSERT INTO appointments (id, customer_name, starts_at, duration_minutes, business_date, status, created_at, updated_at)
    VALUES (?, 'x', ?, 60, ?, 'booked', ?, ?)`);
  const line = sql(`INSERT INTO appointment_services (id, appointment_id, sort_order, product_id, name, price, service_minutes, staff_id,
    starts_at, duration, processing, finishing, cleanup, status) VALUES (?, ?, 0, 'prod-1', 'Haircut', 100, 60, ?, ?, ?, 0, 0, 0, 'pending')`);
  // 1,000 visits over 31 days. Both people are booked all day, save a gap too short for the service every hour.
  const people = sql('SELECT id FROM staff WHERE does_services = 1 AND left_on IS NULL').all().map((row) => row.id);
  let count = 0;
  app.db.getDatabase().transaction(() => {
    for (let ahead = 40; ahead < 71; ahead++) {
      for (let slot = 0; slot < 33; slot++) {
        const hour = 9 + Math.floor(slot / people.length) % 12;
        const starts = at(day(ahead), `${String(hour).padStart(2, '0')}:00`);
        const id = `full-${++count}`;
        insert.run(id, starts, day(ahead), starts, starts);
        line.run(`l-${id}`, id, people[slot % people.length], starts, 45);
      }
    }
  })();
  const timed = async (body, what) => {
    const made = await entry({ date_from: day(40), date_to: day(70), ...body });
    const started = performance.now();
    const found = await openings(made.id);
    const took = performance.now() - started;
    console.log(`openings, ${count} visits, ${what}: ${took.toFixed(0)} ms, ${found.length} found`);
    // The aim is well under a second; the limit here leaves room for a slow machine.
    assert.ok(took < 4000, `${what}: ${took} ms`);
    return found;
  };
  assert.equal((await timed({}, 'anyone, nothing fits')).length, 0);
  assert.equal((await timed({ staff_id: mina }, 'one person, nothing fits')).length, 0);
  sql("UPDATE products SET service_duration_minutes = 15 WHERE id = 'prod-1'").run();
  assert.equal((await timed({}, 'anyone, short gaps fit')).length, 6);
});

test('a repeated booking from the waitlist is tied to the first visit, and a refused one leaves the entry waiting', async () => {
  const wanted = await entry({ date_to: day(60) });
  ok(await book({ starts_at: `${day(27)}T15:00` }));
  const repeated = { waitlist_id: wanted.id, starts_at: `${day(20)}T15:00`, repeat: { every_weeks: 1, count: 3 } };
  const count = () => sql('SELECT COUNT(*) AS n FROM appointments').get().n;
  const before = count();
  const refused = await book(repeated);
  assert.deepEqual([refused.status, refused.body.code], [409, 'series_clash'], JSON.stringify(refused.body));
  assert.equal(count(), before);
  assert.equal((await list()).find((row) => row.id === wanted.id).status, 'waiting');

  const { appointment, series } = ok(await book({ ...repeated, repeat: { ...repeated.repeat, skip: [day(27)] } }));
  assert.equal(series.changed, 1);
  const booked = (await list()).find((row) => row.id === wanted.id);
  assert.deepEqual([booked.status, booked.appointment_id], ['booked', appointment.id]);
});
