// Staff without sign-in, giving and removing it, leaving and return, and each person's own price.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app, owner, anu, ben, cleo;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const call = (method, path, body, as) => app.call(method, path, body, as);
const sql = () => app.db.getDatabase();
const get = async (id) => ok(await call('GET', `/staff/${id}`)).staff;
const add = async (body) => ok(await call('POST', '/staff', body)).staff;
const login = (identifier, password) => call('POST', '/auth/login', { identifier, password }, '');
/** Sends an edit on the version now saved. */
const edit = async (method, id, end, body = {}, as) => call(method, `/staff/${id}${end}`, { version: (await get(id)).version, ...body }, as);
const book = async (staff_id, starts_at, service_ids = ['prod-1']) =>
  ok(await call('POST', '/appointments',
    { customer_name: 'Tara', starts_at, lines: service_ids.map((service_id) => ({ service_id, staff_id })) })).appointment;
const staffOf = (visit) => sql().prepare('SELECT staff_id FROM appointment_services WHERE appointment_id = ?').get(visit.id).staff_id;

before(async () => {
  app = await startApp();
  owner = sql().prepare("SELECT id FROM users WHERE role = 'owner'").get().id;
  anu = (await add({ name: 'Anu' })).id;
  ben = (await add({ name: 'Ben' })).id;
  cleo = (await add({ name: 'Cleo' })).id;
});
after(() => app.close());

test('a person needs only a name, and their phone may repeat', async () => {
  const person = await get(anu);
  assert.deepEqual([person.sign_in, person.does_services, person.is_active, person.email, person.phone], [false, true, 1, null, null]);
  const first = await add({ name: 'Dee', phone: '9123456780', job_title: 'Nail artist', colour: '#aa3366' });
  const second = await add({ name: 'Eve', phone: '9123456780' });
  assert.equal(first.phone, second.phone);
  assert.deepEqual([first.job_title, first.colour, first.sign_in], ['Nail artist', '#aa3366', false]);
  assert.equal(sql().prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
  // Typing an email on the person makes no user.
  ok(await edit('PUT', anu, '', { email: 'anu@example.com', password: 'anu-pass-1' }));
  assert.equal(sql().prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);
});

test('sign-in is given, removed at once, and given again', async () => {
  assert.equal((await edit('PUT', anu, '/signin', { email: 'anu@example.com', role: 'stylist' })).status, 400);
  assert.equal(ok(await edit('PUT', anu, '/signin', { email: 'anu@example.com', password: 'anu-pass-1', role: 'stylist' })).staff.sign_in, true);
  const session = ok(await login('anu@example.com', 'anu-pass-1')).access_token;
  assert.equal((await call('GET', '/orders', undefined, session)).status, 200);

  const removed = ok(await call('DELETE', `/staff/${anu}/signin`)).staff;
  assert.deepEqual([removed.sign_in, removed.is_active], [false, 1]);
  assert.equal((await call('GET', '/orders', undefined, session)).status, 401);
  assert.equal((await login('anu@example.com', 'anu-pass-1')).status, 401);

  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal((await edit('PUT', anu, '/signin', {})).status, 400);
  ok(await edit('PUT', anu, '/signin', { password: 'anu-pass-2' }));
  ok(await login('anu@example.com', 'anu-pass-2'));
  assert.equal((await call('GET', '/orders', undefined, session)).status, 401);
});

test('owner accounts and the last owner are protected', async () => {
  ok(await call('POST', '/staff', { name: 'Mia', email: 'mia@example.com', password: 'mia-pass', role: 'manager' }));
  const manager = ok(await login('mia@example.com', 'mia-pass')).access_token;
  for (const [method, end] of [['PUT', ''], ['PUT', '/signin'], ['DELETE', '/signin'], ['POST', '/leave-salon'], ['DELETE', '']]) {
    assert.equal((await edit(method, owner, end, { name: 'X' }, manager)).status, 403, `${method} ${end}`);
  }
  assert.equal((await edit('PUT', ben, '/signin', { email: 'ben@example.com', password: 'ben-pass', role: 'owner' }, manager)).status, 403);
  for (const [method, end, body] of [['DELETE', '/signin'], ['POST', '/leave-salon'], ['DELETE', ''], ['PUT', '/signin', { role: 'manager' }]]) {
    const res = await edit(method, owner, end, body);
    assert.equal(res.status, 400, `${method} ${end} ${JSON.stringify(res.body)}`);
  }
});

test('two people editing: the second is told', async () => {
  const { version } = await get(ben);
  ok(await call('PUT', `/staff/${ben}`, { name: 'Ben K', version }));
  const stale = await call('PUT', `/staff/${ben}`, { name: 'Benny', version });
  assert.deepEqual([stale.status, stale.body.code, stale.body.current.name], [409, 'stale', 'Ben K']);
  assert.equal((await call('PUT', `/staff/${ben}/signin`, { email: 'b@example.com', password: 'ben-pass', role: 'stylist', version })).status, 409);
  assert.equal((await get(ben)).name, 'Ben K');
});

test('the person\'s own price applies to booking, POS and preview; a price in the request does not', async () => {
  ok(await edit('PUT', ben, '/services', { services: [{ service_id: 'prod-1', offered: true, price: 500, duration_minutes: 45 }] }));
  assert.equal((await edit('PUT', ben, '/services', { services: [{ service_id: 'prod-1', price: -1 }] })).status, 400);
  assert.equal((await edit('PUT', ben, '/services', { services: [{ service_id: 'prod-11' }] })).status, 400);
  const items = [
    { product_id: 'prod-1', quantity: 1, performed_by_user_id: ben, price: 1, unit_price: 1 },
    { product_id: 'prod-1', quantity: 1, performed_by_user_id: cleo, price: 1 },
  ];
  assert.deepEqual(ok(await call('POST', '/tax/preview', { items })).items.map((item) => item.unit_price), [500, 350]);
  const { order } = ok(await call('POST', '/orders', { items }));
  assert.deepEqual(order.items.map((item) => item.unit_price), [500, 350]);

  const visit = await book(ben, '2027-05-03T10:00');
  assert.deepEqual([visit.lines[0].price, visit.lines[0].duration, visit.duration_minutes], [500, 45, 45]);
  ok(await edit('PUT', ben, '/services', { services: [{ service_id: 'prod-1', price: 700 }] }));
  const checkout = ok(await call('POST', `/appointments/${visit.id}/checkout`));
  assert.equal(sql().prepare('SELECT unit_price FROM order_items WHERE order_id = ?').get(checkout.order.id).unit_price, 500);
});

test('who does not do services, and staff without sign-in, in names and reports', async () => {
  ok(await edit('PUT', cleo, '', { does_services: false }));
  const listed = ok(await call('GET', '/staff')).staff.find((person) => person.id === cleo);
  assert.equal(listed.does_services, false);
  const { order } = ok(await call('POST', '/orders', { stylist_id: ben, items: [{ product_id: 'prod-1', quantity: 1 }] }));
  assert.equal(ok(await call('GET', `/orders/${order.id}`)).order.stylist.name, 'Ben K');
  const { performance } = ok(await call('GET', '/reports/staff-performance'));
  assert.equal(performance.some((person) => person.id === cleo), false);
  assert.equal(performance.some((person) => person.id === ben), true);
});

test('leaving moves bookings without making a clash, or leaves them without a person', async () => {
  const from = (await add({ name: 'Fay' })).id;
  const to = (await add({ name: 'Gia' })).id;
  const clashing = await book(from, '2027-06-01T10:00');
  const free = await book(from, '2027-06-01T15:00');
  await book(to, '2027-06-01T10:00');

  const asked = await edit('POST', from, '/leave-salon');
  assert.deepEqual([asked.status, asked.body.code, asked.body.upcoming.length], [409, 'choose', 2]);
  const refused = await edit('POST', from, '/leave-salon', { move_to: to });
  assert.deepEqual([refused.status, refused.body.code], [409, 'clash']);
  assert.deepEqual(refused.body.clashes.map((clash) => [clash.visit_id, clash.types]), [[clashing.id, ['staff_busy']]]);
  assert.deepEqual([staffOf(clashing), staffOf(free), (await get(from)).left_on], [from, from, null]);

  const done = ok(await edit('POST', from, '/leave-salon', { move_to: to, unassign_clashes: true }));
  assert.deepEqual([staffOf(clashing), staffOf(free)], [null, to]);
  assert.equal(done.unassigned.length, 1);
  const { today } = require('../dist/main/services/store-context').storeContext();
  assert.deepEqual([done.staff.left_on, done.staff.is_active, done.staff.sign_in], [today, 0, false]);
  assert.equal(sql().prepare("SELECT COUNT(*) AS n FROM visit_events WHERE type = 'staff_changed'").get().n, 2);
  const gone = { customer_name: 'Uma', starts_at: '2027-06-02T10:00', lines: [{ service_id: 'prod-1', staff_id: from }] };
  const refusal = await call('POST', '/appointments', { ...gone, book_anyway: true });
  assert.deepEqual([refusal.status, refusal.body.clashes[0].type], [409, 'staff_unavailable']);
  assert.equal((await edit('PUT', from, '/signin', { email: 'f@example.com', password: 'fay-pass', role: 'stylist' })).status, 409);

  const back = ok(await edit('POST', from, '/return')).staff;
  assert.deepEqual([back.left_on, back.is_active, back.sign_in], [null, 1, false]);
});

test('lines moved to one person are checked against each other', async () => {
  const [from, other, to] = [(await add({ name: 'Hal' })).id, (await add({ name: 'Ida' })).id, (await add({ name: 'Jo' })).id];
  await book(from, '2027-07-01T11:00');
  const second = await book(other, '2027-07-01T11:00');
  sql().prepare('UPDATE appointment_services SET staff_id = ? WHERE appointment_id = ?').run(from, second.id);
  const res = await edit('POST', from, '/leave-salon', { move_to: to });
  assert.deepEqual([res.body.code, res.body.clashes.length], ['clash', 1]);
  ok(await edit('POST', from, '/leave-salon', { move_to: null }));
});

test('only someone without history can be deleted', async () => {
  const res = await call('DELETE', `/staff/${ben}`);
  assert.deepEqual([res.status, res.body.code], [409, 'history']);
  const spare = (await add({ name: 'Spare', email: 's@example.com', password: 'spare-pass', role: 'stylist' })).id;
  sql().prepare(`INSERT INTO waitlist (id, customer_name, service_ids, staff_id, date_from, date_to, created_at, updated_at)
    VALUES ('w1', 'Wait', '[]', ?, '2027-01-01', '2027-01-01', '', '')`).run(spare);
  const wanted = await call('DELETE', `/staff/${spare}`);
  assert.deepEqual([wanted.status, wanted.body.code], [409, 'history']);
  sql().prepare("DELETE FROM waitlist WHERE id = 'w1'").run();
  ok(await call('DELETE', `/staff/${spare}`));
  assert.equal(sql().prepare('SELECT 1 FROM staff WHERE id = ? UNION SELECT 1 FROM users WHERE id = ?').get(spare, spare), undefined);
});
