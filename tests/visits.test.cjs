// The flow of a visit and its ticket: every row of docs/design/scheduler.md 4.1.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app, add, asCashier, asMina, mina, ravi, zed;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const set = (values) => app.db.upsertSettings(values);
const line = (service_id, staff_id) => ({ service_id, staff_id });
const stock = (id) => sql('SELECT stock_quantity AS n FROM products WHERE id = ?').get(id).n;
const orderCount = () => sql('SELECT COUNT(*) AS n FROM orders').get().n;

before(async () => {
  app = await startApp(); // Asia/Kolkata
  set({ country: 'IN', currency: 'INR', tax_registered: 'true', tax_scheme: 'regular', state_code: '29', gstin: '29AAAAA0000A1Z5' });
  // Open round the clock, so that "now" is always inside working hours.
  for (let day = 0; day < 7; day++) {
    sql('INSERT OR REPLACE INTO opening_hours (weekday, opens, closes, closed) VALUES (?, ?, ?, 0)').run(day, '00:00', '00:00');
  }
  sql("UPDATE products SET tax_type = 'exclusive', tax_rate = 18").run();
  sql("INSERT INTO products (id, name, price, kind, tax_type, tax_rate, track_inventory, stock_quantity) VALUES ('oil', 'Oil', 200, 'retail', 'exclusive', 18, 1, 10)").run();
  add = async (name, role) => {
    const { staff } = ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role }));
    return [staff.id, ok(await app.call('POST', '/auth/login', { email: `${name}@example.com`, password: `${name}-pass` }, '')).access_token];
  };
  [mina, asMina] = await add('mina', 'stylist');
  [ravi] = await add('ravi', 'stylist');
  [zed] = await add('zed', 'stylist');
  [, asCashier] = await add('cash', 'cashier');
});
after(() => app.close());

let requests = 0;
const walkIn = async (lines, body = {}) => ok(await app.call('POST', '/appointments/walk-in', {
  client_request_id: `request-${++requests}`, customer_name: `Client ${requests}`, lines, ...body,
})).appointment;
const post = (visit, path, body = {}, as) => app.call('POST', `/appointments/${visit.id}/${path}`, body, as);
const read = async (visit) => ok(await app.call('GET', '/appointments?q=' + encodeURIComponent(visit.customer_name)))
  .appointments.find((found) => found.id === visit.id);
const start = (visit, index = 0, body = {}, as) => post(visit, `lines/${visit.lines[index].id}/start`, { book_anyway: true, ...body }, as);
const done = (visit, index = 0, as) => post(visit, `lines/${visit.lines[index].id}/done`, {}, as);
const undo = async (visit, index = 0) => post(visit, `lines/${visit.lines[index].id}/undo`, { version: (await read(visit)).version });
const addLines = async (visit, lines, extra = {}) =>
  post(visit, 'lines', { version: (await read(visit)).version, lines, book_anyway: true, ...extra });
const remove = async (visit, lineId, as) => app.call('DELETE', `/appointments/${visit.id}/lines/${lineId}`,
  { version: (await read(visit)).version, reason: 'changed mind' }, as);
const sell = async (visit, items) => post(visit, 'products', { version: (await read(visit)).version, items });
const cancel = async (visit) => app.call('PATCH', `/appointments/${visit.id}/status`,
  { status: 'cancelled', reason: 'client_left', version: (await read(visit)).version });
const ticket = async (id) => ok(await app.call('GET', `/orders/${id}`)).order;
const active = (order) => order.items.filter((item) => item.status !== 'cancelled');
const bill = async (orderId) => ok(await app.call('POST', '/bills/generate', { order_id: orderId })).bill;
const pay = async (billId, amount) => ok(await app.call('POST', `/bills/${billId}/payment`, { method: 'cash', amount }));
const book = async (lines, body = {}) => ok(await app.call('POST', '/appointments', {
  customer_name: 'Booked', lines, book_anyway: true, ...body,
})).appointment;

/** The ticket and its bill add up to exactly the items on it. */
async function totalsRight(orderId) {
  const order = await ticket(orderId);
  const sum = (field) => Math.round(active(order).reduce((total, item) => total + item[field], 0) * 100) / 100;
  assert.equal(order.subtotal, sum('subtotal'));
  assert.equal(order.tax_amount, sum('tax_amount'));
  assert.equal(order.total, Math.round((order.subtotal + order.tax_amount + order.round_off) * 100) / 100);
  if (order.bill) assert.deepEqual([order.bill.total, order.bill.tax_amount], [order.total, order.tax_amount]);
  return order;
}

test('a walk-in waits with a token, once per request, and no ticket', async () => {
  const count = orderCount();
  const body = { client_request_id: 'same', customer_name: 'Meena', lines: [line('prod-1', 'any')] };
  const [first, second] = await Promise.all([body, body].map((sent) => app.call('POST', '/appointments/walk-in', sent)));
  assert.deepEqual([first.status, second.status], [201, 201]);
  assert.equal(first.body.appointment.id, second.body.appointment.id);
  const visit = first.body.appointment;
  assert.deepEqual([visit.visit_status, visit.source, visit.stage, visit.order_id, visit.order_ids], ['arrived', 'walk_in', 'waiting', null, []]);
  assert.deepEqual([visit.lines[0].staff_id, visit.lines[0].starts_at, visit.lines[0].requested], [null, null, false]);
  assert.equal((await walkIn([line('prod-1', mina)])).token, visit.token + 1);
  assert.equal((await walkIn([line('prod-1', mina)], { customer_name: undefined })).customer_name, 'Walk-in');
  assert.equal(orderCount(), count);
  for (const bad of [{ lines: [] }, { lines: [line('oil', mina)] }, { lines: [line('prod-1', 'nobody')] }, { client_request_id: '' }]) {
    assert.equal((await app.call('POST', '/appointments/walk-in', { ...body, client_request_id: 'other', ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await app.call('POST', '/appointments/walk-in', body, asMina)).status, 403);
});

test('a walk-in for anyone gets the price of whoever takes it, also before the start', async () => {
  const visit = await walkIn([line('prod-1', 'any'), line('prod-1', mina)]);
  sql("INSERT INTO staff_services (staff_id, product_id, price, duration_minutes) VALUES (?, 'prod-1', 777, 20)").run(mina);
  const { appointment } = ok(await app.call('PUT', `/appointments/${visit.id}`, {
    version: visit.version, book_anyway: true, lines: visit.lines.map((saved) => ({ id: saved.id, staff_id: mina })),
  }));
  sql("DELETE FROM staff_services WHERE staff_id = ? AND product_id = 'prod-1'").run(mina);
  assert.deepEqual(appointment.lines.map((saved) => saved.price), [777, visit.lines[1].price]);
});

test('tokens count again on each business day, also past midnight', async () => {
  // A business day may start before noon only, so the salon moves to where it is five in the morning.
  const ahead = ((5 - new Date().getUTCHours() + 36) % 24) - 12;
  set({ timezone: `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}` });
  const before = await walkIn([line('prod-1', mina)]);
  set({ business_day_start_time: '07:00' }); // This moment still belongs to yesterday.
  const taken = new Map(sql('SELECT business_date, MAX(token) AS token FROM appointments GROUP BY business_date').all()
    .map((row) => [row.business_date, row.token]));
  const night = await walkIn([line('prod-1', mina)]);
  assert.ok(night.business_date < before.business_date);
  // In the evening that day is also the one of the tests above.
  assert.equal(night.token, (taken.get(night.business_date) ?? 0) + 1);
  set({ business_day_start_time: '00:00' });
  assert.equal((await walkIn([line('prod-1', mina)])).token, before.token + 1);
  set({ timezone: 'Asia/Kolkata' });
});

test('start makes the ticket, asks who for "any", and repeats succeed', async () => {
  const visit = await walkIn([line('prod-1', 'any'), line('prod-2', mina)]);
  const count = orderCount();
  const asked = await start(visit);
  assert.equal(asked.status, 409);
  assert.equal(asked.body.code, 'needs_person');
  assert.ok(asked.body.free_people.some((person) => person.id === ravi));
  assert.equal(orderCount(), count);

  sql('INSERT INTO staff_services (staff_id, product_id, offered, price) VALUES (?, ?, 1, 999)').run(ravi, 'prod-1');
  const both = await Promise.all([start(visit, 0, { staff_id: ravi }), start(visit, 0, { staff_id: ravi })]);
  assert.deepEqual(both.map((res) => res.status), [200, 200]);
  assert.equal(orderCount(), count + 1);
  sql('DELETE FROM staff_services WHERE staff_id = ?').run(ravi);
  const { appointment } = both[0].body;
  assert.deepEqual([appointment.visit_status, appointment.lines[0].status, appointment.lines[0].price], ['in_service', 'in_progress', 999]);
  assert.ok(appointment.lines[0].starts_at);
  const order = await totalsRight(appointment.order_id);
  assert.equal(order.status, 'in-service');
  assert.equal(order.stylist_id, ravi);
  assert.deepEqual(order.items.map((item) => [item.unit_price, item.performed_by_user_id, item.status]),
    [[999, ravi, 'in-service'], [appointment.lines[1].price, mina, 'pending']]);
  assert.ok(order.tax_amount > 0);
  assert.deepEqual(appointment.order_ids, [order.id]);

  const finished = ok(await done(visit)).appointment;
  assert.equal(finished.visit_status, 'in_service');
  assert.equal(ok(await done(visit)).appointment.version, finished.version);
  assert.equal(ok(await start(visit)).appointment.version, finished.version);
  assert.equal((await done(visit, 1)).status, 409);
  ok(await start(visit, 1));
  const all = ok(await done(visit, 1)).appointment;
  assert.deepEqual([all.visit_status, all.stage], ['done', 'ready_to_pay']);
  const events = ok(await app.call('GET', `/appointments/${visit.id}/events`)).events;
  assert.equal(events.filter((event) => ['start', 'done'].includes(event.data.action)).length, 4);
});

test('a late start moves this visit only, and undo puts it back', async () => {
  const at = (minutes) => new Date(Math.floor((Date.now() + minutes * 60_000) / 60_000) * 60_000).toISOString();
  const local = (iso) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 16);
  const visit = await book([
    { ...line('prod-1', zed), starts_at: local(at(-30)) },
    { ...line('prod-2', zed), after_previous: true },
  ]);
  const following = await book([{ ...line('prod-1', zed), starts_at: visit.lines[1].local_start }], { customer_name: 'Next' });

  const moved = ok(await start(visit)).appointment;
  const delay = Date.parse(moved.lines[1].starts_at) - Date.parse(visit.lines[1].starts_at);
  assert.ok(delay >= 30 * 60_000 && delay < 32 * 60_000, String(delay));
  assert.equal(moved.lines[0].starts_at, visit.lines[0].starts_at);
  assert.equal((await read(following)).lines[0].starts_at, following.lines[0].starts_at);
  const order = await ticket(moved.order_id);
  assert.equal(order.status, 'in-service');

  const back = ok(await undo(visit)).appointment;
  assert.deepEqual([back.visit_status, back.lines[0].status, back.lines[0].started_at], ['arrived', 'pending', null]);
  assert.equal(back.lines[1].starts_at, visit.lines[1].starts_at);
  assert.equal((await ticket(moved.order_id)).status, 'pending');
  assert.equal((await undo(visit)).status, 409);
  assert.equal((await post(visit, `lines/${visit.lines[0].id}/undo`, { version: 1 })).body.code, 'stale');

  // Done, then undone, is running again.
  ok(await start(visit));
  ok(await done(visit));
  assert.equal(ok(await undo(visit)).appointment.lines[0].status, 'in_progress');
  ok(await done(visit));
  ok(await cancel(following));
});

test('lines and products added or removed keep the ticket, its tax and the stock right', async () => {
  const visit = await walkIn([line('prod-1', mina)]);
  // Before there is a ticket, an added line makes none.
  const count = orderCount();
  const two = ok(await addLines(visit, [line('prod-2', 'any')])).appointment;
  assert.deepEqual([two.lines.length, two.lines[1].starts_at, two.lines[1].staff_id, orderCount()], [2, null, null, count]);

  const sold = ok(await sell(visit, [{ product_id: 'oil', quantity: 2, performed_by_user_id: mina }])).appointment;
  assert.equal(orderCount(), count + 1);
  assert.equal(stock('oil'), 8);
  const orderId = sold.order_id;
  assert.equal((await totalsRight(orderId)).items.length, 3);
  assert.equal((await ticket(orderId)).status, 'pending');
  assert.equal((await sell(visit, [{ product_id: 'prod-1', quantity: 1 }])).status, 400);
  assert.equal((await sell(visit, [{ product_id: 'oil', quantity: 99 }])).status, 400);
  assert.equal((await post(visit, 'products', { version: 1, items: [] })).body.code, 'stale');
  assert.equal((await post(visit, 'products', { version: sold.version, items: [{ product_id: 'oil', quantity: 1, price: 1 }] })).status, 200);
  assert.equal((await ticket(orderId)).items.at(-1).unit_price, 200);
  assert.equal(stock('oil'), 7);
  // Also what goes on a ticket that was already there says who sold it.
  const sellers = sql("SELECT created_by FROM stock_moves WHERE product_id = 'oil' AND reason = 'sale' AND order_id = ?").all(orderId);
  assert.equal(sellers.length, 2);
  assert.ok(sellers.every((move) => move.created_by));

  const more = ok(await addLines(visit, [line('prod-5', ravi)])).appointment;
  assert.equal((await totalsRight(orderId)).items.length, 5);
  const before = (await ticket(orderId)).total;
  const fewer = ok(await remove(visit, more.lines[2].id)).appointment;
  assert.equal(fewer.lines.length, 2);
  assert.ok((await totalsRight(orderId)).total < before);
  assert.equal((await remove(visit, more.lines[2].id)).status, 404);

  // A started line needs an owner or manager.
  ok(await start(visit));
  assert.equal((await remove(visit, visit.lines[0].id, asCashier)).status, 403);
  assert.equal((await app.call('DELETE', `/appointments/${visit.id}/lines/${visit.lines[0].id}`, { version: 1 })).status, 400);
  ok(await remove(visit, visit.lines[0].id));
  await totalsRight(orderId);
  assert.equal((await read(visit)).visit_status, 'arrived');
});

test('removing the only service cancels the empty ticket', async () => {
  const visit = await walkIn([line('prod-1', mina)]);
  const { appointment } = ok(await start(visit));
  const gone = ok(await remove(visit, visit.lines[0].id)).appointment;
  assert.deepEqual([gone.visit_status, gone.order_id, gone.order_ids], ['arrived', null, []]);
  assert.equal((await ticket(appointment.order_id)).status, 'cancelled');
  ok(await cancel(visit));
});

test('the Tickets screen and the visit follow each other', async () => {
  const visit = await walkIn([line('prod-1', mina), line('prod-2', mina)]);
  const { appointment } = ok(await start(visit));
  const orderId = appointment.order_id;
  const item = (await ticket(orderId)).items[1];
  const path = `/orders/${orderId}/items/${item.id}`;
  ok(await app.call('PATCH', `${path}/cancel`));
  assert.equal((await read(visit)).lines.length, 1);
  await totalsRight(orderId);
  ok(await app.call('PATCH', `${path}/restore`));
  assert.equal((await read(visit)).lines.length, 2);
  ok(await app.call('PATCH', `/order-items/${orderId}/items/${item.id}/cancel`));
  assert.equal((await read(visit)).lines.length, 1);

  ok(await app.call('POST', `/orders/${orderId}/items`, { items: [{ product_id: 'prod-5', performed_by_user_id: ravi }, { product_id: 'oil' }] }));
  const after = await read(visit);
  assert.deepEqual(after.lines.map((l) => [l.service_id, l.staff_id, l.status]), [['prod-1', mina, 'in_progress'], ['prod-5', ravi, 'pending']]);
  await totalsRight(orderId);

  // A cancelled ticket unlinks the lines; the visit keeps its state and can get a new one.
  const before = stock('oil');
  ok(await app.call('PATCH', `/orders/${orderId}/status`, { status: 'cancelled' }));
  assert.equal(stock('oil'), before + 1);
  const free = await read(visit);
  assert.deepEqual([free.visit_status, free.order_id, free.order_ids], ['in_service', null, []]);
  const again = ok(await start(free, 1)).appointment;
  assert.notEqual(again.order_id, orderId);
  assert.equal(active(await totalsRight(again.order_id)).length, 2);
});

test('a finished visit whose ticket is cancelled stays done and can be checked out again', async () => {
  const visit = await walkIn([line('prod-1', mina)]);
  const { order } = ok(await post(visit, 'checkout'));
  assert.equal((await post(visit, 'checkout')).status, 409);
  ok(await app.call('PATCH', `/orders/${order.id}/status`, { status: 'cancelled' }));
  assert.equal((await read(visit)).visit_status, 'done');
  assert.notEqual(ok(await post(visit, 'checkout')).order.id, order.id);
});

test('cancelling a visit cancels its unpaid ticket, and is refused once paid', async () => {
  const visit = await walkIn([line('prod-1', mina)]);
  const sold = ok(await sell(visit, [{ product_id: 'oil', quantity: 1 }])).appointment;
  const held = stock('oil');
  ok(await cancel(visit));
  assert.equal(stock('oil'), held + 1);
  assert.equal((await ticket(sold.order_id)).status, 'cancelled');
  const gone = await read(visit);
  assert.deepEqual([gone.order_id, gone.order_ids, gone.stage], [null, [], 'cancelled']);
  assert.equal((await start(visit)).status, 409);
  assert.equal((await addLines(visit, [line('prod-1', mina)])).status, 409);

  const paying = await walkIn([line('prod-1', mina)]);
  const sale = ok(await sell(paying, [{ product_id: 'oil', quantity: 1 }])).appointment;
  await pay((await bill(sale.order_id)).id, 1);
  assert.equal((await cancel(paying)).status, 409);
  assert.equal((await read(paying)).visit_status, 'arrived');
});

test('part paid, then paid, then extra work goes on a new ticket', async () => {
  const visit = await walkIn([line('prod-1', mina), line('prod-2', mina)]);
  const first = ok(await start(visit)).appointment.order_id;
  const open = await bill(first);
  await pay(open.id, 100);
  assert.equal((await read(visit)).stage, 'in_service');
  // The new total may not fall below what is paid.
  const big = ok(await sell(visit, [{ product_id: 'oil', quantity: 1 }])).appointment;
  assert.equal(big.order_id, first);
  await totalsRight(first);

  const full = (await ticket(first)).bill.balance;
  await pay(open.id, full);
  assert.equal((await read(visit)).stage, 'in_service', 'paid ahead stays in service');
  assert.equal((await app.call('PATCH', `/orders/${first}/status`, { status: 'in-service' })).status, 409);
  const paidItem = (await ticket(first)).items[0];
  assert.equal((await app.call('PATCH', `/order-items/${paidItem.id}/status`, { status: 'pending' })).status, 409);
  assert.equal((await remove(visit, visit.lines[1].id)).status, 409);
  ok(await done(visit));
  ok(await start(visit, 1));
  assert.equal((await undo(visit, 1)).status, 409);
  assert.equal(ok(await done(visit, 1)).appointment.stage, 'paid');

  const frozen = await ticket(first);
  const extra = ok(await addLines(visit, [line('prod-5', ravi)])).appointment;
  assert.equal(extra.order_id, first);
  assert.equal(extra.order_ids.length, 2);
  assert.deepEqual([extra.visit_status, extra.stage], ['in_service', 'in_service']);
  const second = await totalsRight(extra.order_ids[1]);
  assert.deepEqual(second.items.map((item) => item.product_id), ['prod-5']);
  assert.deepEqual(await ticket(first), frozen);
  assert.equal(ok(await start(extra, 2)).appointment.order_ids.length, 2);
  const finished = ok(await done(extra, 2)).appointment;
  assert.equal(finished.stage, 'part_paid');
  const owed = await bill(extra.order_ids[1]);
  await pay(owed.id, owed.total);
  assert.equal((await read(visit)).stage, 'paid');
  assert.equal((await post(visit, 'checkout')).status, 409);

  // A product alone after payment also makes a ticket of its own, which the visit still shows.
  const late = ok(await sell(visit, [{ product_id: 'oil', quantity: 1 }])).appointment;
  assert.equal(late.order_ids.length, 3);
  assert.equal(late.stage, 'part_paid');
});

test('one ticket for a group, with names, and one person leaving', async () => {
  const day = '2027-05-10T';
  const mother = await book([{ ...line('prod-1', mina), starts_at: `${day}10:00` }], { customer_name: 'Rhea', customer_phone: '98111 44444' });
  const child = await book([{ ...line('prod-1', ravi), starts_at: `${day}10:00` }],
    { customer_name: 'Kid', group_with: mother.id, one_ticket: true });
  const count = orderCount();
  const started = ok(await start(mother)).appointment;
  assert.equal(orderCount(), count + 1);
  const order = await totalsRight(started.order_id);
  assert.deepEqual(order.items.map((item) => item.special_instructions), ['Rhea', 'Kid']);
  assert.equal(order.customer_id, started.customer_id);
  let other = await read(child);
  assert.deepEqual([other.order_id, other.visit_status], [order.id, 'booked']);

  ok(await start(child));
  assert.equal(orderCount(), count + 1);
  ok(await undo(child));
  ok(await sell(child, [{ product_id: 'oil', quantity: 1 }]));
  const held = stock('oil');
  // Arrived again after the undo, so the child can still be cancelled.
  ok(await cancel(child));
  assert.equal(stock('oil'), held + 1);
  const left = await totalsRight(order.id);
  assert.deepEqual(active(left).map((item) => item.special_instructions), ['Rhea']);
  assert.notEqual(left.status, 'cancelled');
  other = await read(child);
  assert.deepEqual([other.order_id, other.order_ids], [null, []]);
});

test('checking out a group member puts everyone on one ticket and leaves their status', async () => {
  const day = '2027-05-11T';
  const mother = await book([{ ...line('prod-1', mina), starts_at: `${day}10:00` }], { customer_name: 'Sia' });
  const child = await book([{ ...line('prod-1', ravi), starts_at: `${day}10:00` }],
    { customer_name: 'Sia junior', group_with: mother.id, one_ticket: true });
  const first = ok(await post(mother, 'checkout'));
  assert.equal(active(await totalsRight(first.order.id)).length, 2);
  assert.equal((await read(child)).visit_status, 'booked');
  assert.equal((await post(mother, 'checkout')).status, 409);
  assert.equal(ok(await post(child, 'checkout')).order.id, first.order.id);
  assert.equal((await read(child)).visit_status, 'done');
});

test('a booked visit with a ticket can still be changed, on both sides', async () => {
  const day = '2027-05-12T';
  const visit = await book([{ ...line('prod-1', mina), starts_at: `${day}10:00` }], { customer_name: 'Lina' });
  const sold = ok(await sell(visit, [{ product_id: 'oil', quantity: 1 }])).appointment;
  const changed = ok(await app.call('PUT', `/appointments/${visit.id}`, {
    version: sold.version, book_anyway: true, lines: [{ id: visit.lines[0].id, staff_id: ravi }, line('prod-2', zed)],
  })).appointment;
  assert.equal(changed.lines.length, 2);
  const order = await totalsRight(sold.order_id);
  assert.deepEqual(active(order).map((item) => [item.product_id, item.performed_by_user_id]),
    [['prod-1', ravi], ['oil', null], ['prod-2', zed]]);
  assert.equal(order.stylist_id, ravi);
  assert.equal((await app.call('PUT', `/appointments/${visit.id}`, { notes: 'old screen' })).status, 409);
});

test('staff start and finish only their own lines, and see only their part', async () => {
  const [noor, asNoor] = await add('noor', 'stylist');
  const visit = await walkIn([line('prod-1', noor), line('prod-2', ravi), line('prod-5', 'any')]);
  assert.equal((await start(visit, 1, {}, asNoor)).status, 404);
  assert.equal((await start(visit, 2, { staff_id: noor }, asNoor)).status, 404);
  assert.equal((await start(visit, 0, { staff_id: ravi }, asNoor)).status, 403);
  const mine = ok(await start(visit, 0, {}, asNoor)).appointment;
  assert.deepEqual(mine.lines.map((l) => l.id), [visit.lines[0].id]);
  assert.deepEqual([mine.lines[0].price, mine.order_id, mine.order_ids], [undefined, undefined, undefined]);
  const finished = ok(await done(visit, 0, asNoor)).appointment;
  assert.equal(finished.lines[0].status, 'done');
  assert.equal(finished.order_id, undefined);
  assert.equal((await done(visit, 1, asNoor)).status, 404);
  for (const [path, body] of [[`lines/${visit.lines[0].id}/undo`, {}], ['lines', {}], ['products', {}]]) {
    assert.equal((await post(visit, path, body, asNoor)).status, 403, path);
  }
  assert.equal((await post(visit, 'checkout', {}, asNoor)).status, 403);
  // Booking over a clash is for the desk, so a busy person cannot start a second client.
  const other = await walkIn([line('prod-1', noor)]);
  const again = await walkIn([line('prod-1', noor)]);
  ok(await start(other, 0, {}, asNoor));
  assert.equal((await start(again, 0, {}, asNoor)).body.code, 'clash');
});

test('a busy person needs "book anyway", and unfinished lines stay open', async () => {
  const running = await walkIn([line('prod-1', zed)]);
  ok(await start(running));
  const waiting = await walkIn([line('prod-1', zed)]);
  const refused = await start(waiting, 0, { book_anyway: false });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'clash');
  assert.equal(refused.body.clashes[0].type, 'staff_busy');
  assert.equal((await read(waiting)).visit_status, 'arrived');
  ok(await start(waiting));
  // Yesterday's running service is still running, and can be finished but not un-started.
  sql("UPDATE appointment_services SET started_at = '2020-01-01T10:00:00.000Z' WHERE appointment_id = ?").run(running.id);
  assert.equal((await read(running)).visit_status, 'in_service');
  assert.equal((await undo(running)).status, 409);
  ok(await done(running));
});

test('someone leaving does not change a ticket already paid', async () => {
  const [ira] = await add('ira', 'stylist');
  const visit = await walkIn([line('prod-1', ravi), line('prod-2', ira)]);
  const orderId = ok(await start(visit)).appointment.order_id;
  const owed = await bill(orderId);
  await pay(owed.id, owed.total);
  const paid = await ticket(orderId);
  const { staff } = ok(await app.call('GET', `/staff/${ira}`));
  ok(await app.call('POST', `/staff/${ira}/leave-salon`, { version: staff.version, move_to: null }));
  assert.notEqual((await read(visit)).lines[1].staff_id, ira);
  assert.deepEqual(await ticket(orderId), paid);
});

test('without tax the ticket adds up too, and a POS ticket is left alone', async () => {
  set({ country: 'US', currency: 'USD', tax_registered: 'false' });
  sql("UPDATE products SET tax_type = 'none', tax_rate = 0").run();
  const visit = await walkIn([line('prod-1', mina)]);
  const orderId = ok(await start(visit)).appointment.order_id;
  ok(await addLines(visit, [line('prod-2', ravi)]));
  ok(await sell(visit, [{ product_id: 'oil', quantity: 1 }]));
  const order = await totalsRight(orderId);
  assert.equal(order.tax_amount, 0);
  ok(await remove(visit, (await read(visit)).lines[1].id));
  await totalsRight(orderId);

  const count = sql('SELECT COUNT(*) AS n FROM visit_events').get().n;
  const sale = ok(await app.call('POST', '/orders', { items: [{ product_id: 'prod-1' }] })).order;
  ok(await app.call('POST', `/orders/${sale.id}/items`, { items: [{ product_id: 'prod-2' }] }));
  ok(await app.call('PATCH', `/orders/${sale.id}/items/${sale.items[0].id}/cancel`));
  ok(await app.call('PATCH', `/orders/${sale.id}/status`, { status: 'in-service' }));
  ok(await app.call('PATCH', `/orders/${sale.id}/status`, { status: 'cancelled' }));
  assert.equal(sql('SELECT COUNT(*) AS n FROM visit_events').get().n, count);
});
