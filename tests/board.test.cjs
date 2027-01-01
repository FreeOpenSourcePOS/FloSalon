// The service board and the service slip: docs/design/scheduler.md 5.1, 5.3 and 6.2.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
require('./helpers/midday.cjs');
const { startApp } = require('./helpers/app.cjs');

let app, asCashier, asMina, mina, ravi, printer;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const line = (service_id, staff_id) => ({ service_id, staff_id });

before(async () => {
  app = await startApp(); // Asia/Kolkata
  // Open round the clock, so that "now" is always inside working hours.
  for (let day = 0; day < 7; day++) {
    sql('INSERT OR REPLACE INTO opening_hours (weekday, opens, closes, closed) VALUES (?, ?, ?, 0)').run(day, '00:00', '00:00');
  }
  const add = async (name, role) => {
    const { staff } = ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role }));
    return [staff.id, ok(await app.call('POST', '/auth/login', { email: `${name}@example.com`, password: `${name}-pass` }, '')).access_token];
  };
  [mina, asMina] = await add('mina', 'stylist');
  [ravi] = await add('ravi', 'stylist');
  [, asCashier] = await add('cash', 'cashier');
});
after(() => app.close());

let requests = 0;
const walkIn = async (lines, body = {}) => ok(await app.call('POST', '/appointments/walk-in', {
  client_request_id: `request-${++requests}`, customer_name: `Client ${requests}`, lines, ...body,
})).appointment;
const post = (visit, path, body = {}) => app.call('POST', `/appointments/${visit.id}/${path}`, body);
const start = async (visit, index = 0) => ok(await post(visit, `lines/${visit.lines[index].id}/start`, { book_anyway: true })).appointment;
const done = async (visit, index = 0) => ok(await post(visit, `lines/${visit.lines[index].id}/done`)).appointment;
const board = async (as) => ok(await app.call('GET', '/board', undefined, as));
const ids = (cards) => cards.map((card) => card.id);
const freeIds = (data) => data.free.map((person) => person.id);
const slip = (visit, as) => app.call('POST', `/print/service-slip/${visit.id}`, {}, as);

test('cards move through the columns, with waiting times and free people', async () => {
  const first = await walkIn([line('prod-1', mina)]);
  const second = await walkIn([line('prod-1', mina)]);
  let data = await board(asCashier);
  assert.deepEqual(ids(data.waiting), [first.id, second.id]);
  assert.deepEqual([data.in_service, data.ready, data.paid_count, data.slip_on_start], [[], [], 0, false]);
  assert.equal(data.waiting[0].wait_minutes, 0);
  assert.ok(data.waiting[1].wait_minutes > 0);
  assert.ok(freeIds(data).includes(mina) && freeIds(data).includes(ravi));
  assert.equal(data.free.find((person) => person.id === mina).next_client, first.customer_name);

  const running = await start(first);
  data = await board();
  assert.deepEqual([ids(data.waiting), ids(data.in_service)], [[second.id], [first.id]]);
  assert.ok(!freeIds(data).includes(mina) && freeIds(data).includes(ravi));

  await done(running);
  data = await board();
  assert.deepEqual([ids(data.in_service), ids(data.ready)], [[], [first.id]]);
  assert.ok(data.ready[0].amount > 0);
  assert.equal(data.ready[0].pay_order_id, running.order_id);
  assert.ok(freeIds(data).includes(mina));

  const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: running.order_id }));
  ok(await app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash', amount: bill.total }));
  data = await board();
  assert.deepEqual([ids(data.ready), data.paid_count], [[], 1]);
});

test('bookings show from an hour before, and past ones are late', async () => {
  const at = (minutes) => new Date(Date.now() + minutes * 60_000 + 330 * 60_000).toISOString().slice(0, 16);
  const book = async (minutes, name) => ok(await app.call('POST', '/appointments', {
    customer_name: name, book_anyway: true, lines: [{ ...line('prod-1', ravi), starts_at: at(minutes) }],
  })).appointment;
  const late = await book(-10, 'Late');
  const soon = await book(30, 'Soon');
  const later = await book(180, 'Later');
  const { waiting } = await board();
  const byId = new Map(waiting.map((card) => [card.id, card]));
  // Around midnight a booking can fall on another business day.
  if (late.business_date === soon.business_date && soon.business_date === later.business_date) {
    assert.equal(byId.get(late.id).late, true);
    assert.equal(byId.get(soon.id).late, false);
    assert.ok(!byId.has(later.id));
  }
});

test('the board is only for those who run the day', async () => {
  assert.equal((await app.call('GET', '/board', undefined, asMina)).status, 403);
});

test('the slip holds the services, and never a price or a phone number', async () => {
  const visit = await walkIn([line('prod-1', mina), line('prod-2', ravi)], { customer_phone: '9876543210', notes: 'Sensitive skin' });
  const { renderSlip } = require('../dist/main/printers/slip');
  const stored = ok(await app.call('GET', '/appointments?q=' + encodeURIComponent(visit.customer_name)))
    .appointments.find((found) => found.id === visit.id);
  const text = JSON.stringify(renderSlip({ visit: stored, copy: false, settings: { language: 'en' }, latin: true }).lines);
  for (const part of [visit.customer_name, stored.lines[0].name, stored.lines[1].name, 'mina', 'ravi', 'Sensitive skin']) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(!text.includes('9876543210'));
  for (const item of stored.lines) assert.ok(!text.includes(String(item.price)), `price ${item.price}`);

  assert.equal((await slip(visit)).status, 400); // the default printer is not set up yet
  sql('DELETE FROM printers').run();
  printer = ok(await app.call('POST', '/printers', { name: 'Desk', connection_type: 'webusb' })).printer;
  const printed = ok(await slip(visit));
  assert.ok(!Buffer.from(printed.bytes).toString('latin1').includes('9876543210'));
});

test('one\'s own slip holds one\'s own services, and another\'s is refused', async () => {
  assert.ok(printer);
  const shared = await walkIn([line('prod-1', mina), line('prod-2', ravi)]);
  const own = Buffer.from(ok(await slip(shared, asMina)).bytes).toString('latin1');
  assert.ok(own.includes('mina') && !own.includes('ravi'));
  const others = await walkIn([line('prod-1', ravi)]);
  assert.equal((await slip(others, asMina)).status, 404);
  // A second print of the same visit is marked as a copy.
  assert.ok(Buffer.from(ok(await slip(shared)).bytes).toString('latin1').includes('Copy'));
});
