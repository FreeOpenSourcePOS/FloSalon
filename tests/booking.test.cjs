// The booking API with visits of several lines. The old request shape is in appointments.test.cjs.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app, asCashier, asManager, asAnu, anu, bela, chitra;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = () => app.db.getDatabase();

before(async () => {
  app = await startApp(); // Asia/Kolkata
  const add = async (name, role) => {
    const { staff } = ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role }));
    return [staff.id, ok(await app.call('POST', '/auth/login', { email: `${name}@example.com`, password: `${name}-pass` }, '')).access_token];
  };
  [anu, asAnu] = await add('anu', 'stylist');
  [bela] = await add('bela', 'stylist');
  [chitra] = await add('chitra', 'stylist');
  [, asCashier] = await add('cash', 'cashier');
  [, asManager] = await add('mani', 'manager');
  sql().prepare('UPDATE staff SET does_services = 0 WHERE id NOT IN (?, ?, ?)').run(anu, bela, chitra);
  // Hair colour: 90 active, 30 processing, 15 finishing, 10 clean-up.
  sql().prepare("UPDATE products SET processing_minutes = 30, finishing_minutes = 15, cleanup_minutes = 10 WHERE id = 'prod-3'").run();
  sql().prepare("UPDATE products SET resource_group = 'Facial room' WHERE id = 'prod-7'").run();
});
after(() => app.close());

const line = (service_id, staff_id, more = {}) => ({ service_id, staff_id, ...more });
const post = (body, as) => app.call('POST', '/appointments', { customer_name: 'Tara', ...body }, as);
const book = async (starts_at, lines, more = {}, as) => ok(await post({ starts_at, lines, ...more }, as)).appointment;
const put = (id, body, as) => app.call('PUT', `/appointments/${id}`, body, as);
const status = (visit, value, more = {}, as) =>
  app.call('PATCH', `/appointments/${visit.id}/status`, { status: value, version: visit.version, ...more }, as);
const check = async (body, as) => ok(await app.call('POST', '/appointments/check', body, as));
const list = async (query, as) => ok(await app.call('GET', `/appointments?${query}`, undefined, as)).appointments;
const events = async (id) => ok(await app.call('GET', `/appointments/${id}/events`)).events;
const clashTypes = (res) => {
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body.code, 'clash', JSON.stringify(res.body));
  return res.body.clashes.map((clash) => clash.type);
};
const count = () => sql().prepare('SELECT COUNT(*) AS n FROM appointments').get().n;

test('lines run in series or together, with terms from the service or the person', async () => {
  ok(await app.call('PUT', `/staff/${bela}/services`, { version: 1, services: [{ service_id: 'prod-5', offered: true, price: 999, duration_minutes: 20 }] }));
  const visit = await book('2027-04-05T10:00', [
    line('prod-3', anu, { price: 1 }), line('prod-5', bela, { same_time: true, price: 1 }), line('prod-1', anu, { cleanup: 5 }),
  ]);
  assert.deepEqual(visit.lines.map((l) => [l.local_start.slice(11), l.staff_id, l.price, l.duration, l.processing, l.finishing, l.cleanup, l.requested]), [
    ['10:00', anu, 1800, 90, 30, 15, 10, true],
    ['10:00', bela, 999, 20, 0, 0, 0, true],
    ['12:15', anu, 350, 30, 0, 0, 5, true],
  ]);
  assert.deepEqual([visit.duration_minutes, visit.local_start, visit.staff_id, visit.version], [165, '2027-04-05T10:00', anu, 1]);
  assert.deepEqual([visit.status, visit.visit_status, visit.stage, visit.needs_attention], ['booked', 'booked', 'booked', false]);

  // What was booked stays as booked when the service changes; a changed person keeps the price.
  sql().prepare("UPDATE products SET price = 2000, processing_minutes = 5 WHERE id = 'prod-3'").run();
  const moved = ok(await put(visit.id, {
    version: 1, lines: visit.lines.map((l, i) => ({ id: l.id, ...(i === 0 ? { staff_id: chitra, processing: 40 } : {}) })),
  })).appointment;
  assert.deepEqual([moved.lines[0].staff_id, moved.lines[0].price, moved.lines[0].processing, moved.version], [chitra, 1800, 40, 2]);
  assert.deepEqual(moved.lines.map((l) => l.id), visit.lines.map((l) => l.id));
  sql().prepare("UPDATE products SET price = 1800, processing_minutes = 30 WHERE id = 'prod-3'").run();

  // Moving the visit keeps the gaps; a line left out is removed.
  const later = ok(await put(visit.id, { version: 2, starts_at: '2027-04-05T13:00' })).appointment;
  assert.deepEqual(later.lines.map((l) => l.local_start.slice(11)), ['13:00', '13:00', '15:15']);
  const shorter = ok(await put(visit.id, { version: 3, lines: [{ id: later.lines[0].id }] })).appointment;
  assert.equal(shorter.lines.length, 1);

  const history = await events(visit.id);
  assert.deepEqual(history.map((e) => e.type), ['created', 'staff_changed', 'moved', 'changed']);
  assert.equal(history[1].data.before.lines[0].staff_name, 'anu');
  assert.equal(history[1].data.after.lines[0].staff_name, 'chitra');
  assert.equal(history[0].user_name, 'Asha');
  assert.equal((await app.call('GET', `/appointments/${visit.id}/events`, undefined, asAnu)).status, 403);
});

test('any takes the free person with the least work that day, and nobody free is refused', async () => {
  const day = '2027-04-06T';
  await book(`${day}09:00`, [line('prod-3', anu)]);
  await book(`${day}09:00`, [line('prod-1', bela)]);
  const picked = await book(`${day}14:00`, [line('prod-1', 'any')]);
  assert.deepEqual([picked.lines[0].staff_id, picked.lines[0].requested], [chitra, false]);
  // Two at once take two people, and never the one named beside them.
  const pair = await book(`${day}16:00`, [line('prod-1', 'any'), line('prod-1', chitra, { same_time: true })]);
  assert.equal(pair.lines[0].staff_id, bela);

  await book(`${day}18:00`, [line('prod-1', anu), line('prod-1', bela, { same_time: true }), line('prod-1', chitra, { same_time: true })]);
  const before = count();
  const full = await post({ starts_at: `${day}18:00`, lines: [line('prod-1', 'any')], book_anyway: true });
  assert.deepEqual([full.status, full.body.code, full.body.line], [409, 'nobody_free', 0]);
  const asked = await check({ starts_at: `${day}18:00`, lines: [line('prod-1', 'any')] });
  assert.deepEqual([asked.lines[0].nobody_free, asked.lines[0].free_people, asked.lines[0].staff_id], [true, [], null]);
  assert.deepEqual(asked.next_free, [`${day}18:30`, `${day}18:45`, `${day}19:00`]);
  assert.equal(count(), before);

  const busy = await check({ starts_at: `${day}18:00`, lines: [line('prod-1', anu)] });
  assert.deepEqual(busy.clashes.map((c) => [c.type, c.severity, c.index]), [['staff_busy', 'warn', 0]]);
  assert.equal(busy.next_free[0], `${day}18:30`);
});

test('a resource is proposed, can be chosen, and a full one needs an override with a reason', async () => {
  const room = async (name) => ok(await app.call('POST', '/schedule/resources', { name, kind: 'room', group_name: 'Facial room', capacity: 1 })).resource.id;
  const one = await room('Room 1');
  const two = await room('Room 2');
  const day = '2027-04-07T';
  const first = await book(`${day}10:00`, [line('prod-7', anu)]);
  assert.deepEqual([first.lines[0].resource_id, first.lines[0].resource_name], [one, 'Room 1']);
  const second = await book(`${day}10:00`, [line('prod-7', bela)], { customer_name: 'Lena' });
  assert.equal(second.lines[0].resource_id, two);

  const third = { starts_at: `${day}10:00`, lines: [line('prod-7', chitra)], customer_name: 'Meera' };
  assert.deepEqual(clashTypes(await post(third)), ['resource_full']);
  assert.deepEqual(clashTypes(await post({ ...third, book_anyway: true })), ['resource_full']);
  assert.equal((await post({ ...third, override: { reason: ' ' } })).status, 400);
  assert.equal((await post({ ...third, override: { reason: 'Shares' } }, asCashier)).status, 403);
  const forced = ok(await post({ ...third, override: { reason: 'Shares' } }, asManager)).appointment;
  assert.deepEqual([forced.lines[0].resource_id, forced.needs_attention, forced.attention], [one, true, ['resource_full']]);
  const override = (await events(forced.id)).find((e) => e.type === 'override');
  assert.deepEqual([override.reason, override.user_name, override.data.clashes[0].type], ['Shares', 'mani', 'resource_full']);

  // A chosen resource must be one of the service's group.
  assert.equal((await post({ starts_at: `${day}15:00`, lines: [line('prod-1', anu, { resource_id: one })] })).status, 400);
  const chosen = await book(`${day}15:00`, [line('prod-7', anu, { resource_id: two })]);
  assert.equal(chosen.lines[0].resource_id, two);
});

test('warnings can be booked anyway, some things never', async () => {
  const day = '2027-04-08T';
  const { customer } = ok(await app.call('POST', '/customers', { name: 'Nia', phone: '98765 22222' }));
  await book(`${day}10:00`, [line('prod-1', anu)], { customer_id: customer.id });
  const again = { starts_at: `${day}10:00`, lines: [line('prod-1', bela)], customer_id: customer.id };
  assert.deepEqual(clashTypes(await post(again)), ['client_busy']);
  const anyway = ok(await post({ ...again, book_anyway: true }, asCashier)).appointment;
  assert.equal((await events(anyway.id)).at(-1).type, 'book_anyway');
  // An accepted warning is not asked about again when something else changes.
  ok(await put(anyway.id, { version: 1, notes: 'short', lines: [{ id: anyway.lines[0].id }] }));

  assert.deepEqual(clashTypes(await post({ starts_at: `${day}22:00`, lines: [line('prod-1', anu)] })), ['outside_hours']);
  const past = await check({ starts_at: '2026-01-05T10:00', lines: [line('prod-1', anu)] });
  assert.deepEqual([past.in_past, past.clashes], [true, []]);

  // Only people who do services can be booked, and booking never switches that on.
  const desk = sql().prepare("SELECT id FROM staff WHERE name = 'cash'").get().id;
  const refused = await post({ starts_at: `${day}12:00`, lines: [line('prod-1', desk)], override: { reason: 'x' } });
  assert.deepEqual(clashTypes(refused), ['staff_unavailable']);
  assert.equal((await post({ starts_at: `${day}12:00`, staff_id: desk, service_ids: ['prod-1'] })).status, 409);
  assert.equal(sql().prepare('SELECT does_services AS n FROM staff WHERE id = ?').get(desk).n, 0);
  assert.equal((await post({ starts_at: `${day}12:00`, lines: [line('prod-1', 'nobody')] })).status, 400);
  assert.equal((await post({ starts_at: `${day}12:00`, lines: [] })).status, 400);
  assert.equal((await post({ starts_at: `${day}12:00`, lines: [line('prod-11', anu)] })).status, 400);
});

test('two bookings of one slot at once, and a stale edit', async () => {
  const day = '2027-04-09T';
  const body = { starts_at: `${day}10:00`, lines: [line('prod-1', anu)] };
  const tries = await Promise.all([post(body), post({ ...body, customer_name: 'Lena' })]);
  assert.deepEqual(tries.map((res) => res.status).sort(), [201, 409]);
  const visit = tries.find((res) => res.status === 201).body.appointment;

  ok(await put(visit.id, { version: 1, notes: 'first' }));
  for (const res of [await put(visit.id, { version: 1, notes: 'second' }), await status(visit, 'confirmed')]) {
    assert.deepEqual([res.status, res.body.code, res.body.current.notes, res.body.current.version], [409, 'stale', 'first', 2]);
  }
  assert.equal((await put(visit.id, { lines: [{ id: visit.lines[0].id }] })).status, 409);
});

test('the old request shape never flattens a visit with several people or special timing', async () => {
  const day = '2027-04-10T';
  const several = await book(`${day}10:00`, [line('prod-1', anu), line('prod-1', bela)]);
  const special = await book(`${day}14:00`, [line('prod-3', chitra)]);
  for (const visit of [several, special]) {
    const res = await put(visit.id, { staff_id: anu, service_ids: ['prod-1'], starts_at: `${day}17:00`, duration_minutes: 30 });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /several people or special timing/);
    // Notes alone leave the lines alone.
    assert.equal(ok(await put(visit.id, { notes: 'kept' })).appointment.lines.length, visit.lines.length);
  }
  // Checking out a visit of several people gives each line to its own person.
  const { order } = ok(await app.call('POST', `/appointments/${several.id}/checkout`));
  const ticket = ok(await app.call('GET', `/orders/${order.id}`)).order;
  assert.deepEqual(ticket.items.map((i) => i.performed_by_user_id), [anu, bela]);
});

test('statuses follow the table, with reasons, and count against the client', async () => {
  const { customer } = ok(await app.call('POST', '/customers', { name: 'Omi', phone: '98765 33333' }));
  const past = () => book('2026-02-02T10:00', [line('prod-1', anu)], { customer_id: customer.id, book_anyway: true });
  let visit = await book('2027-04-12T10:00', [line('prod-1', anu)], { customer_id: customer.id });
  const set = async (value, more, as) => { visit = ok(await status(visit, value, more, as)).appointment; return visit; };

  assert.equal((await status(visit, 'no_show')).status, 409); // Not before the start.
  assert.equal((await status(visit, 'in_service')).status, 409); // No line has started.
  await set('confirmed');
  assert.deepEqual([visit.status, visit.visit_status], ['booked', 'confirmed']);
  assert.equal((await status(visit, 'arrived', {}, asAnu)).status, 200);
  visit = (await list('start_date=2027-04-12'))[0];
  assert.deepEqual([visit.visit_status, visit.stage], ['arrived', 'waiting']);
  assert.ok(visit.arrived_at);
  assert.equal(ok(await status(visit, 'arrived')).appointment.version, visit.version); // Repeating changes nothing.
  await set('booked');
  assert.equal((await status(visit, 'cancelled')).status, 400);
  assert.equal((await status(visit, 'cancelled', { reason: 'other' })).status, 400);
  assert.equal((await status(visit, 'cancelled', { reason: 'nonsense' })).status, 400);
  await set('cancelled', { reason: 'late_cancel' });
  assert.equal((await status(visit, 'arrived')).status, 409);
  assert.equal((await put(visit.id, { version: visit.version, notes: 'x' })).status, 409);

  // Book again checks the time again.
  const taker = await book('2027-04-12T10:00', [line('prod-1', anu)], { customer_name: 'Lena' });
  assert.deepEqual(clashTypes(await status(visit, 'booked')), ['staff_busy']);
  await set('booked', { book_anyway: true });
  assert.equal(visit.cancel_reason, null);
  ok(await status(taker, 'cancelled', { reason: 'other', note: 'Moved away' }));
  await set('cancelled', { reason: 'late_cancel' });

  const missed = await past();
  const gone = ok(await status(missed, 'no_show', { note: 'Did not call' })).appointment;
  assert.deepEqual(gone.client_record, { no_shows: 1, late_cancels: 1 });
  assert.deepEqual((await check({ customer_id: customer.id, starts_at: '2027-04-13T10:00', lines: [line('prod-1', anu)] })).client_record,
    { no_shows: 1, late_cancels: 1 });
  assert.equal((await events(gone.id)).find((e) => e.type === 'status').data.note, 'Did not call');

  // Done without starting, then reopened while unpaid.
  visit = await past();
  await set('done');
  assert.deepEqual([visit.status, visit.stage, visit.lines[0].status], ['completed', 'ready_to_pay', 'done']);
  await set('in_service');
  assert.equal(visit.lines[0].status, 'pending');
  await set('arrived');
});

test('staff without manage read only their own lines, and no money', async () => {
  const day = '2027-04-14';
  const { customer } = ok(await app.call('POST', '/customers', { name: 'Pia', phone: '98765 44444' }));
  sql().prepare("UPDATE customers SET notes = 'Allergic to PPD' WHERE id = ?").run(customer.id);
  const visit = await book(`${day}T10:00`, [line('prod-5', anu), line('prod-7', bela)], { customer_id: customer.id, notes: 'Short' });
  const theirs = await book(`${day}T16:00`, [line('prod-1', bela)], { customer_name: 'Hidden Client' });

  const seen = await list(`start_date=${day}`, asAnu);
  assert.equal(seen.length, 1);
  const [own] = seen;
  assert.deepEqual([own.customer_name, own.customer_phone, own.customer_notes, own.notes], ['Pia', '+919876544444', 'Allergic to PPD', 'Short']);
  assert.deepEqual([own.lines.length, own.lines[0].staff_id, own.duration_minutes], [1, anu, 45]);
  const json = JSON.stringify(seen);
  for (const secret of [bela, 'bela', 'Basic Facial', 'prod-7', 'Room', 'price', '600', '400', 'order', 'stage', 'client_record',
    'customer_id', customer.id, theirs.id, 'Hidden']) {
    assert.ok(!json.includes(`${secret}`), `${secret} is visible`);
  }
  assert.deepEqual(await list('q=Hidden', asAnu), []);
  assert.deepEqual(await list(`q=Hidden&staff_id=${anu}`, asAnu), []);
  const arrived = ok(await status(visit, 'arrived', {}, asAnu)).appointment;
  assert.ok(!JSON.stringify(arrived).includes('price') && !JSON.stringify(arrived).includes('Basic Facial'));
  const stale = await status(visit, 'booked', {}, asAnu);
  assert.equal(stale.status, 403);
  assert.equal((await status(theirs, 'arrived', {}, asAnu)).status, 404);
  assert.equal((await app.call('POST', '/appointments/check', {}, asAnu)).status, 403);
});

test('groups, search, filters and the mark for what needs attention', async () => {
  const day = '2027-04-15';
  const mother = await book(`${day}T10:00`, [line('prod-1', anu)], { customer_name: 'Rhea Kapoor', customer_phone: '98111 22333' });
  const child = await book(`${day}T10:00`, [line('prod-1', bela)], { customer_name: 'Kid Kapoor', group_with: mother.id, one_ticket: true });
  assert.ok(child.group_id);
  const first = (await list(`start_date=${day}`)).find((v) => v.id === mother.id);
  assert.deepEqual([first.group_id, first.one_ticket, child.one_ticket], [child.group_id, true, true]);
  assert.equal((await post({ starts_at: `${day}T12:00`, lines: [line('prod-1', anu)], one_ticket: true })).status, 400);

  assert.deepEqual((await list('q=kapoor')).map((v) => v.id).sort(), [mother.id, child.id].sort());
  assert.deepEqual((await list('q=55555 00000')).map((v) => v.id), []);
  assert.deepEqual((await list('q=98111 22333')).map((v) => v.id), [mother.id]);
  sql().prepare('UPDATE appointments SET token = 41 WHERE id = ?').run(child.id);
  assert.deepEqual((await list('q=%2341')).map((v) => v.id), [child.id]);
  const { order, appointment } = ok(await app.call('POST', `/appointments/${mother.id}/checkout`));
  assert.deepEqual((await list(`q=${order.order_number}`)).map((v) => v.id).sort(), [mother.id, child.id].sort());
  assert.equal(appointment.stage, 'ready_to_pay');
  const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
  ok(await app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash', amount: 100 }));
  assert.equal((await list(`q=${order.order_number}`)).find((v) => v.id === mother.id).stage, 'part_paid');
  assert.deepEqual(await list('q=%25'), []);
  assert.deepEqual((await list(`start_date=${day}&status=done`)).map((v) => v.id), [mother.id]);
  assert.deepEqual((await list(`start_date=${day}&staff_id=${bela}`)).map((v) => v.id), [child.id]);

  ok(await app.call('POST', '/schedule/blocks', { kind: 'leave', staff_id: bela, date: day }));
  const marked = (await list(`start_date=${day}`)).find((v) => v.id === child.id);
  assert.deepEqual([marked.needs_attention, marked.attention], [true, ['staff_on_leave']]);
});

test('after midnight, and both daylight saving days', async () => {
  ok(await app.call('PUT', '/schedule/hours', { hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: '10:00', closes: '02:00' })) }));
  app.db.upsertSettings({ business_day_start_time: '05:00' });
  const night = await book('2027-04-17T01:00', [line('prod-1', anu)]);
  assert.deepEqual([night.business_date, night.local_start], ['2027-04-16', '2027-04-17T01:00']);
  assert.deepEqual((await list('start_date=2027-04-16')).map((v) => v.id), [night.id]);

  app.db.upsertSettings({ timezone: 'America/New_York' });
  const skipped = await post({ starts_at: '2028-03-12T02:30', lines: [line('prod-1', anu)], book_anyway: true });
  assert.deepEqual(clashTypes(skipped), ['time_skipped']);
  // Lengths are real minutes: the next line begins at 03:45, after one hour, not two.
  const spring = await book('2028-03-12T01:45', [line('prod-1', anu, { duration: 60 }), line('prod-1', anu)], { book_anyway: true });
  assert.deepEqual(spring.lines.map((l) => l.local_start.slice(11)), ['01:45', '03:45']);
  assert.equal(spring.business_date, '2028-03-11');
  // The repeated hour means its first pass, and stays where it was when saved again.
  const autumn = await book('2028-11-05T01:30', [line('prod-1', anu, { duration: 60 })], { book_anyway: true });
  assert.equal(autumn.starts_at, '2028-11-05T05:30:00.000Z');
  assert.equal(autumn.lines[0].ends_at, '2028-11-05T06:30:00.000Z');
  const same = ok(await put(autumn.id, { version: 1, notes: 'late', starts_at: '2028-11-05T01:30' })).appointment;
  assert.equal(same.starts_at, '2028-11-05T05:30:00.000Z');
});

test('a day of 300 visits is listed quickly, without a query for each', async () => {
  app.db.upsertSettings({ timezone: 'Asia/Kolkata', business_day_start_time: '00:00' });
  const visit = sql().prepare(`INSERT INTO appointments (id, customer_name, starts_at, duration_minutes, business_date, created_at, updated_at)
    VALUES (?, ?, ?, 30, ?, ?, ?)`);
  const lines = sql().prepare(`INSERT INTO appointment_services (id, appointment_id, sort_order, product_id, name, price, staff_id, starts_at, duration)
    VALUES (?, ?, 0, 'prod-1', 'Haircut', 350, ?, ?, 30)`);
  sql().transaction(() => {
    // Today and two years of other days.
    for (let n = 0; n < 6300; n++) {
      const date = n < 300 ? '2027-05-04' : new Date(Date.parse('2025-05-01') + (n % 700) * 86_400_000).toISOString().slice(0, 10);
      const at = `${date}T${String(4 + (n % 10)).padStart(2, '0')}:00:00.000Z`;
      visit.run(`bulk-${n}`, `Client ${n}`, at, date, at, at);
      lines.run(`bulk-${n}-0`, `bulk-${n}`, [anu, bela, chitra][n % 3], at);
    }
  })();
  const timed = async (query) => {
    const from = performance.now();
    const found = await list(query);
    return [found, performance.now() - from];
  };
  const [day, took] = await timed('start_date=2027-05-04');
  assert.equal(day.length, 300);
  assert.ok(took < 2000, `${Math.round(took)} ms`);
  const [found, searched] = await timed('q=Client 1');
  assert.equal(found.length, 50);
  assert.ok(searched < 2000, `${Math.round(searched)} ms`);

  let queries = 0;
  const db = sql();
  const prepare = db.prepare.bind(db);
  db.prepare = (text) => { queries++; return prepare(text); };
  await list('start_date=2027-05-04');
  db.prepare = prepare;
  assert.ok(queries < 40, `${queries} queries`);
  console.log(`300 visits: ${Math.round(took)} ms, ${queries} queries; search: ${Math.round(searched)} ms`);
});
