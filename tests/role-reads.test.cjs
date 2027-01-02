// What each role may read, including a stylist asking for another stylist's records by id; logging out.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { startApp } = require('./helpers/app.cjs');
const { getJWTSecret } = require('../dist/main/security/jwt-secret');

let app, owner, manager, cashier, mina, ravi;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const as = (who) => async (method, path, body) => app.call(method, path, body, who.token);
const get = (who, path) => app.call('GET', path, undefined, who.token);
const login = async (name) => ok(await app.call('POST', '/auth/login', { email: `${name}@example.com`, password: `${name}-pass` }, '')).access_token;
const sql = () => app.db.getDatabase();

/** A customer with everything a stylist must not see, and a billed, part-paid ticket for them. */
async function visit(stylist, name, phone) {
  const { customer } = ok(await as(owner)('POST', '/customers', {
    name, phone, email: `${name}@mail.test`, address: '1 Road', notes: `${name} is allergic`,
  }));
  const { order } = ok(await as(stylist)('POST', '/orders', {
    customer_id: customer.id, stylist_id: stylist.id, items: [{ product_id: 'prod-1', performed_by_user_id: stylist.id }],
  }));
  const { bill } = ok(await as(cashier)('POST', '/bills/generate', { order_id: order.id }));
  ok(await as(cashier)('POST', `/bills/${bill.id}/payment`, { method: 'card', amount: 100, transaction_id: 'ref-1' }));
  return { customer, order, bill, item: order.items[0] };
}

let hers, his;
before(async () => {
  app = await startApp();
  owner = { token: app.token };
  const add = async (name, role) => {
    const { staff } = ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role }));
    return { id: staff.id, token: await login(name) };
  };
  manager = await add('mona', 'manager');
  cashier = await add('cash', 'cashier');
  mina = await add('mina', 'stylist');
  ravi = await add('ravi', 'stylist');
  hers = await visit(mina, 'Tara', '98765 11111');
  his = await visit(ravi, 'Lena', '98765 22222');
});
after(() => app.close());

test('a stylist lists only their own tickets and bills', async () => {
  const orders = ok(await get(mina, '/orders')).orders;
  assert.deepEqual(orders.map((order) => order.id), [hers.order.id]);
  assert.deepEqual(Object.keys(orders[0].customer).sort(), ['id', 'name', 'notes', 'phone']);
  assert.equal(orders[0].bill.paid_amount, 100);
  assert.equal(orders[0].bill.payment_details, undefined);
  for (const query of [`stylist_id=${ravi.id}`, `customer_id=${his.customer.id}`]) {
    assert.deepEqual(ok(await get(mina, `/orders?${query}`)).orders, [], query);
  }
  assert.deepEqual(ok(await get(mina, '/bills')).bills.map((bill) => bill.id), [hers.bill.id]);
  assert.deepEqual(ok(await get(mina, `/bills?order_id=${his.order.id}`)).bills, []);
  assert.deepEqual(ok(await get(mina, `/bills?customer_id=${his.customer.id}`)).bills, []);
});

test("another stylist's ticket, bill and customer cannot be reached by id", async () => {
  const call = as(mina);
  for (const [method, path, body] of [
    ['GET', `/orders/${his.order.id}`],
    ['GET', `/orders/0${his.order.id}`],
    ['POST', `/orders/${his.order.id}/items`, { items: [{ product_id: 'prod-1', performed_by_user_id: mina.id }] }],
    ['PATCH', `/orders/${his.order.id}/status`, { status: 'in-service' }],
    ['PATCH', `/order-items/${his.item.id}/status`, { status: 'served' }],
    ['GET', `/bills/${his.bill.id}`],
    ['POST', '/printers/print-bill', { billId: his.bill.id }],
    ['POST', '/printers/print-bill', { orderId: his.order.id }],
    ['POST', '/printers/print-bill', { billId: his.bill.id, orderId: hers.order.id }],
    ['POST', `/printers/print-bill/${his.bill.id}/printed`],
    ['GET', `/customers/${his.customer.id}`],
  ]) {
    const res = await call(method, path, body);
    assert.equal(res.status, 404, `${method} ${path}: ${JSON.stringify(res.body)}`);
  }
  assert.equal(sql().prepare('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?').get(his.order.id).n, 1);
  assert.equal(sql().prepare('SELECT printed_at FROM bills WHERE id = ?').get(his.bill.id).printed_at, null);
});

test('a stylist has no customer list, search, wallet or contact details', async () => {
  for (const [method, path, body] of [
    ['GET', '/customers'], ['GET', '/customers?search=a'], ['GET', '/customers/search?q=Le'], ['GET', '/customers-search?q=Le'],
    ['GET', `/customers/${hers.customer.id}/wallet`], ['PUT', `/customers/${hers.customer.id}`, { name: 'X' }],
  ]) assert.equal((await as(mina)(method, path, body)).status, 403, path);

  const { customer } = ok(await get(mina, `/customers/${hers.customer.id}`));
  assert.deepEqual(Object.keys(customer).sort(), ['id', 'name', 'notes', 'phone']);
  const { bill } = ok(await get(mina, `/bills/${hers.bill.id}`));
  assert.deepEqual(Object.keys(bill.customer).sort(), ['id', 'name', 'notes', 'phone']);
  assert.equal(bill.payment_details, undefined);

  // A full phone number finds a walk-in, without what another stylist's client told them.
  const lookup = async (phone) => ok(await get(mina, `/crm/lookup?phone=${encodeURIComponent(phone)}`)).customer;
  assert.deepEqual(Object.keys(await lookup('+919876522222')).sort(), ['id', 'name', 'phone']);
  assert.equal((await lookup('+919876511111')).notes, 'Tara is allergic');
  const made = ok(await as(mina)('POST', '/customers', { name: 'Walk', phone: '98765 33333', email: 'w@mail.test' })).customer;
  assert.equal(made.email, undefined);
});

test('work on a ticket or an appointment opens it', async () => {
  const { order } = ok(await as(cashier)('POST', '/orders', {
    customer_id: his.customer.id, stylist_id: ravi.id, items: [{ product_id: 'prod-1', performed_by_user_id: mina.id }],
  }));
  assert.equal((await get(mina, `/orders/${order.id}`)).status, 200);

  const { customer } = ok(await as(owner)('POST', '/customers', { name: 'Booked' }));
  assert.equal((await get(mina, `/customers/${customer.id}`)).status, 404);
  ok(await as(cashier)('POST', '/appointments', {
    customer_id: customer.id, starts_at: '2027-05-01T10:00', lines: [{ service_id: 'prod-1', staff_id: mina.id }],
  }));
  assert.equal((await get(mina, `/customers/${customer.id}`)).status, 200);
  assert.equal((await get(ravi, `/customers/${customer.id}`)).status, 404);
});

test('the counter still sees everything', async () => {
  for (const who of [owner, manager, cashier]) {
    assert.equal(ok(await get(who, '/orders')).orders.length, 3);
    assert.equal(ok(await get(who, `/bills/${his.bill.id}`)).bill.customer.email, 'Lena@mail.test');
    assert.ok(ok(await get(who, '/bills')).bills[0].payment_details);
    assert.ok(ok(await get(who, '/customers')).data.some((customer) => customer.total_spent > 0));
    assert.equal(ok(await get(who, `/customers/${his.customer.id}`)).customer.walletBalance, 0);
    assert.equal(ok(await get(who, '/customers-search?q=Lena'))[0].email, 'Lena@mail.test');
  }
});

test('settings, tax packs, staff and printers give each role what its screens need', async () => {
  const reads = ['/settings', '/settings/business_name', '/settings/business', '/settings/tax', '/settings/loyalty', '/settings/offline-mode', '/tax-packs'];
  for (const path of reads) {
    for (const who of [mina, cashier]) assert.equal((await get(who, path)).status, 403, path);
    for (const who of [owner, manager]) assert.equal((await get(who, path)).status, 200, path);
  }
  for (const path of ['/settings/TAX/', '/Settings/Business', '/settings/regional']) {
    assert.equal((await get(mina, path)).status, path.endsWith('regional') ? 200 : 403, path);
  }
  for (const who of [manager, cashier, mina]) {
    assert.equal((await get(who, '/settings/network-access')).status, 403);
    assert.equal((await as(who)('PUT', '/settings/network-access', { enabled: true })).status, 403);
  }

  for (const path of ['/staff?search=example.com', '/users?search=example.com']) {
    assert.deepEqual(ok(await get(mina, path)).staff, [], path);
  }
  assert.equal(ok(await get(mina, '/staff?search=rav')).staff[0].email, undefined);
  assert.equal(ok(await get(owner, '/staff?search=example.com')).staff.length, 5);

  const { printer } = ok(await as(owner)('POST', '/printers', { name: 'Net', connection_type: 'network', ip_address: '192.168.1.50' }));
  for (const who of [mina, cashier]) {
    for (const found of [...ok(await get(who, '/printers')).printers, ok(await get(who, `/printers/${printer.id}`)).printer]) {
      assert.ok(found.name && !('ip_address' in found) && !('port' in found) && !('usb_device_path' in found));
    }
  }
  assert.equal(ok(await get(manager, `/printers/${printer.id}`)).printer.ip_address, '192.168.1.50');
});

test('`mine` gives anyone only their own work, without prices, and sign-in says who does services', async () => {
  const at = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const cut = (staff, time) => ({ service_id: 'prod-1', staff_id: staff.id, starts_at: `${at}T${time}` });
  const { staff } = ok(await get(owner, `/staff/${manager.id}`));
  ok(await as(owner)('PUT', `/staff/${manager.id}`, { does_services: true, version: staff.version }));
  const book = async (lines) => ok(await as(owner)('POST', '/appointments', {
    customer_name: 'Mine', lines, book_anyway: true, override: { reason: 'test' },
  })).appointment;
  const shared = await book([cut(manager, '12:00'), cut(ravi, '13:00')]);
  await book([cut(mina, '15:00')]);

  const mine = ok(await get(manager, `/appointments?start_date=${at}&mine=1`)).appointments;
  assert.deepEqual(mine.map((row) => row.id), [shared.id]);
  assert.deepEqual(mine[0].lines.map((line) => [line.staff_id, line.price]), [[manager.id, undefined]]);
  assert.equal(ok(await get(manager, `/appointments?start_date=${at}`)).appointments.length, 2);
  assert.equal((await get(manager, `/appointments?start_date=${at}&mine=1&staff_id=${ravi.id}`)).status, 403);

  assert.equal(ok(await get(manager, '/auth/me')).user.does_services, true);
  assert.equal(ok(await get(cashier, '/auth/me')).user.does_services, false);
});

test('logging out ends that sign-in and no other', async () => {
  const [first, second] = [await login('mina'), await login('mina')];
  const me = async (token) => (await app.call('GET', '/auth/me', undefined, token)).status;
  const renewed = ok(await app.call('POST', '/auth/refresh', {}, first)).access_token;
  ok(await app.call('POST', '/auth/logout', {}, first));
  assert.equal(await me(first), 401);
  assert.equal(await me(renewed), 401);
  assert.equal(await me(second), 200);
  assert.equal((await app.call('POST', '/auth/refresh', {}, first)).status, 401);
  ok(await app.call('POST', '/auth/logout', {}, first));
  ok(await app.call('POST', '/auth/logout', {}, 'not-a-token'));

  // A token issued before the upgrade has no session id.
  const old = jwt.sign({ userId: mina.id, role: 'stylist' }, getJWTSecret(), { expiresIn: '1h' });
  assert.equal(await me(old), 200);
  ok(await app.call('POST', '/auth/logout', {}, old));
  assert.equal(await me(old), 401);

  const exported = ok(await get(owner, '/db/export'));
  assert.equal(exported.data.revoked_sessions, undefined);
  ok(await as(owner)('POST', '/db/import', { data: { ...exported, data: { ...exported.data, revoked_sessions: [] } }, overwrite: true }));
  assert.equal(await me(first), 401);
});
