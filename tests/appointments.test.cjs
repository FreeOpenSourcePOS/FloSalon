const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { instantForLocalTime } = require('../dist/shared/business-date');

let app, asCashier, asMina, mina, ravi;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = () => app.db.getDatabase();

before(async () => {
  app = await startApp(); // Asia/Kolkata
  const add = async (name, role) => {
    const { staff } = ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role }));
    return [staff.id, ok(await app.call('POST', '/auth/login', { email: `${name}@example.com`, password: `${name}-pass` }, '')).access_token];
  };
  [mina, asMina] = await add('mina', 'stylist');
  [ravi] = await add('ravi', 'stylist');
  [, asCashier] = await add('cash', 'cashier');
});
after(() => app.close());

const line = (service_id = 'prod-1', staff_id = mina, more = {}) => ({ service_id, staff_id, ...more });
const create = (body = {}, as) => app.call('POST', '/appointments', {
  customer_name: 'Tara', starts_at: '2027-03-01T10:00', lines: [line('prod-1', mina, { duration: 60 })], ...body,
}, as);
const book = async (body, as) => ok(await create(body, as)).appointment;
const saved = (id) => sql().prepare('SELECT version, starts_at FROM appointments WHERE id = ?').get(id);
const put = (id, body, as) => app.call('PUT', `/appointments/${id}`, { version: saved(id).version, ...body }, as);
const status = (id, value, as) => app.call('PATCH', `/appointments/${id}/status`,
  { status: value, version: saved(id).version, ...(value === 'cancelled' ? { reason: 'client_cancelled' } : {}) }, as);
const list = async (query, as) => ok(await app.call('GET', `/appointments?${query}`, undefined, as)).appointments;

test('one person cannot be booked twice at a time', async () => {
  const first = await book();
  assert.equal(first.starts_at, '2027-03-01T04:30:00.000Z');
  assert.equal(first.ends_at, '2027-03-01T05:30:00.000Z');
  assert.equal(first.local_start, '2027-03-01T10:00');
  for (const [starts_at, duration] of [
    ['2027-03-01T10:00', 60], ['2027-03-01T10:59', 1], ['2027-03-01T09:30', 31], ['2027-03-01T09:00', 180], ['2027-02-28T10:30', 1440],
  ]) assert.equal((await create({ starts_at, lines: [line('prod-1', mina, { duration })] })).status, 409, `${starts_at} ${duration}`);
  const next = await book({ starts_at: '2027-03-01T11:00', lines: [line('prod-1', mina, { duration: 30 })] });
  await book({ starts_at: '2027-03-01T09:00' });
  await book({ lines: [line('prod-1', ravi, { duration: 60 })] });

  // Rescheduling ignores the appointment itself but not the others.
  const toRavi = { starts_at: '2027-03-01T10:45', lines: [{ id: next.lines[0].id, staff_id: ravi, starts_at: '2027-03-01T10:45' }] };
  assert.equal(ok(await put(next.id, { starts_at: '2027-03-01T11:15' })).appointment.duration_minutes, 30);
  assert.equal((await put(next.id, { starts_at: '2027-03-01T10:45' })).status, 409);
  assert.equal((await put(next.id, toRavi)).status, 409);
  assert.equal(saved(next.id).starts_at, '2027-03-01T05:45:00.000Z');

  // A cancelled visit frees the slot and cannot come back once it is taken.
  ok(await status(first.id, 'cancelled'));
  assert.equal((await put(first.id, { notes: 'x' })).status, 409);
  const taker = await book({ customer_name: 'Lena' });
  assert.equal((await status(first.id, 'booked')).status, 409);
  ok(await status(taker.id, 'cancelled'));
  ok(await status(first.id, 'booked'));
  assert.equal((await status(first.id, 'nonsense')).status, 400);
  assert.equal((await status(taker.id, 'done')).status, 409);
});

test('input is checked, phones are E.164 and service details are kept as booked', async () => {
  const day = '2027-03-02T';
  for (const bad of [
    { customer_name: ' ' }, { customer_name: 5 }, { customer_phone: '12' }, { customer_id: 'nobody' }, { customer_id: { a: 1 } },
    { lines: [line('prod-1', 'nobody')] }, { lines: [line('prod-1', null)] },
    { starts_at: '2027-02-30T10:00' }, { starts_at: '2027-03-02T24:00' }, { starts_at: '2027-03-02T10:00Z' }, { starts_at: undefined },
    ...[0, 1.5, '60', 1441].map((duration) => ({ lines: [line('prod-1', mina, { duration })] })),
    { lines: [] }, { lines: undefined }, { lines: [line('prod-11')] }, { lines: [line('x')] }, { lines: 'prod-1' },
    { notes: 'x'.repeat(2001) },
  ]) assert.equal((await create({ starts_at: `${day}10:00`, ...bad })).status, 400, JSON.stringify(bad));
  for (const query of ['start_date=2027-02-30', 'start_date=2027-03-02&end_date=2027-03-01', 'start_date=2027-01-01&end_date=2028-01-01']) {
    assert.equal((await app.call('GET', `/appointments?${query}`)).status, 400, query);
  }
  assert.equal((await app.call('PUT', '/appointments/none', {})).status, 404);

  const made = await book({ starts_at: `${day}10:00`, customer_phone: '98765 12345', lines: [line('prod-1'), line('prod-5')] });
  assert.equal(made.customer_phone, '+919876512345');
  assert.equal(made.duration_minutes, 75);
  const price = made.lines[0].price;
  sql().prepare("UPDATE products SET price = price + 50, name = 'Cut' WHERE id = 'prod-1'").run();
  const changed = ok(await put(made.id, { lines: [line('prod-2'), { id: made.lines[0].id, after_previous: true }] })).appointment;
  assert.deepEqual(changed.lines.map((l) => l.name), ['Hair Wash & Dry', 'Haircut']);
  assert.equal(changed.lines[1].price, price);
  assert.equal(changed.duration_minutes, 50);

  // A linked customer supplies the current name; erasing them takes it out of the booking too.
  const { customer } = ok(await app.call('POST', '/customers', { name: 'Nia', phone: '98765 22222' }));
  assert.equal(ok(await put(made.id, { customer_id: customer.id })).appointment.customer_name, 'Nia');
  ok(await app.call('PUT', `/customers/${customer.id}`, { name: 'Nia K' }));
  const seen = async () => (await list('start_date=2027-03-02')).find((a) => a.id === made.id);
  assert.equal((await seen()).customer_name, 'Nia K');
  ok(await app.call('PATCH', `/appointments/${made.id}/status`, { status: 'cancelled', reason: 'client_left', version: (await seen()).version }));
  ok(await app.call('DELETE', `/customers/${customer.id}`));
  assert.deepEqual([(await seen()).customer_id, (await seen()).customer_name, (await seen()).customer_phone], [customer.id, 'Erased client', null]);
});

test('stylists only reach their own appointments', async () => {
  const day = '2027-03-03';
  const own = await book({ starts_at: `${day}T10:00` }, asCashier);
  const other = await book({ starts_at: `${day}T10:00`, lines: [line('prod-1', ravi)] }, asCashier);
  assert.equal((await list(`start_date=${day}`, asCashier)).length, 2);
  assert.deepEqual((await list(`start_date=${day}&staff_id=${ravi}`)).map((a) => a.id), [other.id]);
  assert.deepEqual((await list(`start_date=${day}`, asMina)).map((a) => a.id), [own.id]);
  assert.equal((await app.call('GET', `/appointments?staff_id=${ravi}`, undefined, asMina)).status, 403);
  assert.equal((await app.call('GET', '/appointments', undefined, '')).status, 401);

  assert.equal((await create({ starts_at: `${day}T12:00` }, asMina)).status, 403);
  assert.equal((await put(own.id, { notes: 'x' }, asMina)).status, 403);
  assert.equal((await app.call('POST', `/appointments/${own.id}/checkout`, {}, asMina)).status, 403);
  assert.equal((await status(other.id, 'arrived', asMina)).status, 404);
  for (const value of ['cancelled', 'no_show', 'booked']) assert.equal((await status(own.id, value, asMina)).status, 403, value);
  ok(await status(own.id, 'arrived', asMina));
  assert.equal((await status(own.id, 'done', asMina)).status, 403);
  assert.equal(ok(await status(own.id, 'done', asCashier)).appointment.visit_status, 'done');
});

test('an appointment becomes one ticket, at the booked prices', async () => {
  const day = '2027-03-04T';
  const orders = () => sql().prepare('SELECT COUNT(*) AS n FROM orders').get().n;
  const made = await book({ starts_at: `${day}10:00`, lines: [line('prod-6'), line('prod-7')], customer_phone: '98765 33333' });
  sql().prepare("UPDATE products SET price = 9999 WHERE id = 'prod-6'").run();
  const count = orders();
  const tries = await Promise.all([1, 2, 3].map(() => app.call('POST', `/appointments/${made.id}/checkout`, {}, asCashier)));
  assert.deepEqual(tries.map((res) => res.status).sort(), [201, 409, 409]);
  assert.equal(orders(), count + 1);
  const { order, appointment } = tries.find((res) => res.status === 201).body;
  assert.equal(order.total, 1100);
  assert.equal(order.status, 'pending');
  assert.equal(appointment.order_id, order.id);
  assert.equal(appointment.order_number, order.order_number);
  assert.equal(appointment.visit_status, 'done');
  const ticket = ok(await app.call('GET', `/orders/${order.id}`)).order;
  assert.deepEqual(ticket.items.map((i) => [i.product_id, i.unit_price, i.performed_by_user_id]), [['prod-6', 500, mina], ['prod-7', 600, mina]]);
  assert.equal(ticket.customer.phone, '+919876533333');
  assert.equal(ok(await app.call('POST', '/bills/generate', { order_id: order.id })).bill.total, 1100);
  assert.equal((await status(made.id, 'cancelled')).status, 409);
  // An unpaid visit can still be changed, and its ticket stays as agreed.
  ok(await put(made.id, { notes: 'x' }));
  assert.equal(ok(await app.call('GET', `/orders/${order.id}`)).order.total, 1100);
  // A cancelled ticket frees its appointment, which can then become a new one.
  ok(await app.call('PATCH', `/orders/${order.id}/status`, { status: 'cancelled' }));
  sql().prepare("UPDATE products SET kind = 'retail' WHERE id = 'prod-7'").run();
  assert.equal((await app.call('POST', `/appointments/${made.id}/checkout`)).status, 409);
  sql().prepare("UPDATE products SET kind = 'service' WHERE id = 'prod-7'").run();
  const again = ok(await app.call('POST', `/appointments/${made.id}/checkout`));
  assert.notEqual(again.order.id, order.id);
  assert.deepEqual([again.order.total, again.appointment.visit_status], [1100, 'done']);
  // Agreed prices cannot come from a request.
  assert.equal(ok(await app.call('POST', '/orders', { items: [{ product_id: 'prod-7' }], agreedPrices: [1] })).order.total, 600);

  // Nothing is left behind when a checkout fails.
  const broken = await book({ starts_at: `${day}12:00`, lines: [line('prod-8')], customer_phone: '98765 44444' });
  sql().prepare("UPDATE products SET track_inventory = 1, stock_quantity = 0 WHERE id = 'prod-8'").run();
  const before = orders();
  assert.equal((await app.call('POST', `/appointments/${broken.id}/checkout`)).status, 400);
  assert.equal(orders(), before);
  assert.equal(sql().prepare("SELECT COUNT(*) AS n FROM customers WHERE phone = '+919876544444'").get().n, 0);
  sql().prepare("UPDATE products SET stock_quantity = 1 WHERE id = 'prod-8'").run();
  ok(await status(broken.id, 'cancelled'));
  assert.equal((await app.call('POST', `/appointments/${broken.id}/checkout`)).status, 409);
  ok(await status(broken.id, 'booked'));
  ok(await app.call('POST', `/appointments/${broken.id}/checkout`));
  assert.equal(sql().prepare("SELECT stock_quantity AS n FROM products WHERE id = 'prod-8'").get().n, 0);
});

test('times follow the store time zone, its business day and daylight saving', async () => {
  const iso = (...args) => instantForLocalTime(...args)?.toISOString() ?? null;
  assert.equal(iso('2027-03-14', '02:30', 'America/New_York'), null);
  assert.equal(iso('2027-03-14', '03:00', 'America/New_York'), '2027-03-14T07:00:00.000Z');
  assert.equal(iso('2027-11-07', '01:30', 'America/New_York'), '2027-11-07T05:30:00.000Z');
  assert.equal(iso('2027-10-03', '02:15', 'Australia/Lord_Howe'), null);

  app.db.upsertSettings({ timezone: 'America/New_York', business_day_start_time: '05:00' });
  assert.equal((await create({ starts_at: '2027-03-14T02:30' })).body.clashes[0].type, 'time_skipped');
  // 01:30 to 03:30 on the wall is one hour, because the clock skips 02:00 to 03:00.
  // The salon is closed at night: book_anyway takes that warning, so each time is asked for with and without it.
  await book({ starts_at: '2027-03-14T01:30', book_anyway: true });
  const late = await create({ starts_at: '2027-03-14T03:29', lines: [line('prod-1', mina, { duration: 10 })] });
  assert.ok(late.body.clashes.some((clash) => clash.type === 'staff_busy'), JSON.stringify(late.body));
  const after = await create({ starts_at: '2027-03-14T03:30' });
  assert.deepEqual(after.body.clashes.map((clash) => clash.type), ['outside_hours']);
  await book({ starts_at: '2027-03-14T03:30', book_anyway: true });
  await book({ starts_at: '2027-03-14T10:00' });
  assert.deepEqual((await list('start_date=2027-03-13')).map((a) => a.local_start), ['2027-03-14T01:30', '2027-03-14T03:30']);
  assert.deepEqual((await list('start_date=2027-03-14')).map((a) => [a.local_start, a.business_date]), [['2027-03-14T10:00', '2027-03-14']]);

  // The second 01:30 of the autumn night keeps its instant when other fields change.
  const night = await book({ starts_at: '2027-11-07T01:30', book_anyway: true });
  sql().prepare("UPDATE appointments SET starts_at = '2027-11-07T06:30:00.000Z' WHERE id = ?").run(night.id);
  sql().prepare("UPDATE appointment_services SET starts_at = '2027-11-07T06:30:00.000Z' WHERE appointment_id = ?").run(night.id);
  const same = ok(await put(night.id, { starts_at: '2027-11-07T01:30', notes: 'late' })).appointment;
  assert.equal(same.starts_at, '2027-11-07T06:30:00.000Z');
});
