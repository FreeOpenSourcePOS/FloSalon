// Allergies, health notes, consent, colour formulas and the card; and that health data is in no other answer.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { roleHasPermission, ROLE_KEYS } = require('../dist/shared/permissions');

let app, asMina, asRavi, asCashier, mina, ravi, tara, other, visit, order, bill;
const SECRET = 'Zebra-allergy';
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const get = async (path, as) => ok(await app.call('GET', path, undefined, as));
const client = async (name, extra = {}) => ok(await app.call('POST', '/customers', { name, ...extra })).customer.id;

before(async () => {
  app = await startApp();
  for (let day = 0; day < 7; day++) {
    sql('INSERT OR REPLACE INTO opening_hours (weekday, opens, closes, closed) VALUES (?, ?, ?, 0)').run(day, '00:00', '00:00');
  }
  const add = async (name, role) => {
    const { staff } = ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role }));
    return [staff.id, ok(await app.call('POST', '/auth/login', { email: `${name}@example.com`, password: `${name}-pass` }, '')).access_token];
  };
  [mina, asMina] = await add('mina', 'stylist');
  [ravi, asRavi] = await add('ravi', 'stylist');
  [, asCashier] = await add('cash', 'cashier');
  tara = await client('Tara', { phone: '98765 11111', notes: 'Likes tea' });
  other = await client('Omar');
  visit = ok(await app.call('POST', '/appointments/walk-in', {
    client_request_id: 'first', customer_id: tara, lines: [{ service_id: 'prod-1', staff_id: mina }],
  })).appointment;
});
after(() => app.close());

test('every role that reads visits may read health, as each visit carries the alert', () => {
  for (const role of ROLE_KEYS) assert.equal(roleHasPermission(role, 'appointments.use') && !roleHasPermission(role, 'health.view'), false, role);
});

test('nothing is saved without consent', async () => {
  const body = { allergies: SECRET, health_notes: 'Asthma' };
  const refused = await app.call('PUT', `/clients/${tara}/health`, body);
  assert.deepEqual([refused.status, refused.body.code], [400, 'consent_needed']);
  assert.equal(sql('SELECT COUNT(*) AS n FROM client_health').get().n, 0);
  const { health } = ok(await app.call('PUT', `/clients/${tara}/health`, { ...body, consent: true }, asMina));
  assert.deepEqual([health.allergies, health.health_notes, health.consent_by, health.consent_by_name], [SECRET, 'Asthma', mina, 'mina']);
  assert.ok(health.consent_at);
  assert.equal((await app.call('PUT', '/clients/nobody/health', { ...body, consent: true })).status, 404);
});

test('a stylist reaches only their own clients', async () => {
  assert.equal((await get(`/clients/${tara}/alerts`, asMina)).alert.allergies, SECRET);
  assert.equal((await app.call('GET', `/clients/${tara}/alerts`, undefined, asRavi)).status, 404);
  assert.equal((await app.call('GET', `/clients/${tara}/card`, undefined, asRavi)).status, 404);
  assert.equal((await app.call('PUT', `/clients/${other}/health`, { consent: true, allergies: 'x' }, asMina)).status, 404);
});

test('visits carry the alert, also on the board and to the person doing them', async () => {
  const alert = { allergies: SECRET, health_notes: 'Asthma' };
  for (const as of [undefined, asMina]) {
    const { appointments } = await get('/appointments', as);
    assert.deepEqual(appointments.find((row) => row.id === visit.id).client_alert, alert);
  }
  const board = await get('/board');
  assert.deepEqual(board.waiting.find((row) => row.id === visit.id).client_alert, alert);
});

test('a walk-in without a card and each client of a group carry their own', async () => {
  const walkIn = ok(await app.call('POST', '/appointments/walk-in', {
    client_request_id: 'no-card', customer_name: 'Passer by', lines: [{ service_id: 'prod-1', staff_id: ravi }],
  })).appointment;
  assert.deepEqual([walkIn.client_alert, walkIn.last_formula], [null, null]);
  const first = ok(await app.call('POST', '/appointments', {
    customer_id: tara, starts_at: '2099-03-02T10:00', lines: [{ service_id: 'prod-1', staff_id: mina }], book_anyway: true,
  })).appointment;
  const second = ok(await app.call('POST', '/appointments', {
    customer_id: other, starts_at: '2099-03-02T10:00', lines: [{ service_id: 'prod-1', staff_id: ravi }], book_anyway: true,
    group_with: first.id,
  })).appointment;
  assert.equal(first.client_alert.allergies, SECRET);
  assert.equal(second.client_alert, null);
});

test('a formula shows on later visits of its category, and can be changed on its day only', async () => {
  const category = sql("SELECT category_id AS id FROM products WHERE id = 'prod-1'").get().id;
  const written = ok(await app.call('POST', `/clients/${tara}/formulas`,
    { service_name: 'Colour', formula: '6.3 + 20 vol', category_id: category, appointment_id: visit.id }, asMina)).formula;
  assert.deepEqual([written.editable, written.staff_name], [true, 'mina']);
  const seen = async () => (await get('/appointments', asMina)).appointments.find((row) => row.id === visit.id).last_formula;
  assert.equal((await seen()).formula, '6.3 + 20 vol');
  // A stylist's entry does not say which card it is; it is copied without knowing.
  assert.equal('customer_id' in await seen(), false);
  const changed = ok(await app.call('PUT', `/clients/formulas/${written.id}`, { formula: '6.4' }, asMina)).formula;
  assert.deepEqual([changed.formula, 'customer_id' in changed], ['6.4', false]);
  const copy = ok(await app.call('POST', `/clients/formulas/${written.id}/copy`, { appointment_id: visit.id }, asMina)).formula;
  assert.deepEqual([copy.formula, copy.appointment_id, copy.editable, 'customer_id' in copy], ['6.4', visit.id, true, false]);
  assert.equal((await app.call('POST', `/clients/formulas/${written.id}/copy`, {}, asRavi)).status, 404);
  sql('DELETE FROM colour_formulas WHERE id = ?').run(copy.id);
  sql("UPDATE colour_formulas SET business_date = '2000-01-01' WHERE id = ?").run(written.id);
  const locked = await app.call('PUT', `/clients/formulas/${written.id}`, { formula: '7' });
  assert.deepEqual([locked.status, locked.body.code], [409, 'formula_locked']);
  assert.equal((await app.call('POST', `/clients/${tara}/formulas`, { service_name: 'Colour', formula: 'x'.repeat(1001) })).status, 400);

  // A service without a category goes by its name.
  sql("INSERT INTO products (id, name, price, kind) VALUES ('loose', 'Loose', 100, 'service')").run();
  const loose = ok(await app.call('POST', '/appointments/walk-in', {
    client_request_id: 'loose', customer_id: other, lines: [{ service_id: 'loose', staff_id: mina }],
  })).appointment;
  assert.equal(loose.last_formula, null);
  ok(await app.call('POST', `/clients/${other}/formulas`, { service_name: 'Loose', formula: 'plain' }));
  assert.equal((await get('/appointments')).appointments.find((row) => row.id === loose.id).last_formula.formula, 'plain');
});

test('the card is trimmed by role', async () => {
  order = ok(await app.call('POST', `/appointments/${visit.id}/checkout`)).order;
  bill = ok(await app.call('POST', '/bills/generate', { order_id: order.id })).bill;
  ok(await app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash' }));
  const ticket = ok(await app.call('POST', '/orders', { customer_id: tara, items: [{ product_id: 'prod-1', performed_by_user_id: ravi }] })).order;

  const full = await get(`/clients/${tara}/card`, asCashier);
  assert.equal(full.client.phone, '+919876511111');
  assert.equal(full.spending.spent, bill.total);
  assert.equal(full.health.allergies, SECRET);
  assert.equal(full.coming.length, 1);
  // No ticket yet, so no amount.
  assert.equal('amount' in full.coming[0], false);
  const { visits } = await get(`/clients/${tara}/visits`, asCashier);
  assert.deepEqual(visits.map((row) => row.order_id).sort(), [order.id, ticket.id].sort());
  assert.equal(visits.find((row) => row.order_id === order.id).amount, bill.total);

  const own = await get(`/clients/${tara}/card`, asMina);
  assert.deepEqual(Object.keys(own.client).sort(), ['id', 'name', 'notes', 'phone']);
  assert.equal(own.spending, undefined);
  const mine = (await get(`/clients/${tara}/visits`, asMina)).visits;
  assert.deepEqual(mine.map((row) => [row.appointment_id, row.amount]), [[visit.id, undefined]]);
  assert.deepEqual(mine[0].services.map((service) => service.staff_id), [mina]);
});

test('older visits come in pages of twenty', async () => {
  const many = await client('Many');
  for (let i = 0; i < 23; i++) ok(await app.call('POST', '/orders', { customer_id: many, items: [{ product_id: 'prod-1' }] }));
  // The same instant for several, so that the cursor has to tell them apart.
  sql("UPDATE orders SET created_at = '2020-01-01T10:00:00.000Z' WHERE customer_id = ?").run(many);
  const first = await get(`/clients/${many}/visits`);
  const second = await get(`/clients/${many}/visits?before=${encodeURIComponent(first.next_before)}`);
  assert.deepEqual([first.visits.length, second.visits.length, second.next_before], [20, 3, null]);
  assert.equal(new Set([...first.visits, ...second.visits].map((row) => row.order_id)).size, 23);
});

test('health data is in no other answer and never in the log', async () => {
  const answers = [];
  for (const path of [
    '/customers', '/customers/search?q=Tara', '/customers-search?q=Tara', `/customers/${tara}`, '/crm/lookup?phone=%2B919876511111',
    '/orders', `/orders/${order.id}`, '/bills', `/bills/${bill.id}`, '/audit', '/audit/export', `/appointments/${visit.id}/events`,
    '/reports/register', `/clients/${tara}/visits`,
  ]) answers.push([path, await get(path)]);
  for (const path of ['/customers', `/customers/${tara}`]) answers.push([path, await get(path, path === '/customers' ? undefined : asMina)]);
  for (const [path, body] of answers) assert.ok(!JSON.stringify(body).includes(SECRET) && !JSON.stringify(body).includes('Asthma'), path);
  const logged = sql("SELECT entity_id, before, after FROM audit_log WHERE action = 'health.saved'").all();
  assert.deepEqual(logged, [{ entity_id: tara, before: null, after: null }]);
});

test('withdrawing clears the health details and the patch tests, and keeps the formulas', async () => {
  const { health } = ok(await app.call('POST', `/clients/${tara}/health/withdraw`));
  assert.deepEqual([health.allergies, health.health_notes, health.consent_at], [null, null, null]);
  assert.ok(health.withdrawn_at);
  assert.equal((await get(`/clients/${tara}/formulas`)).formulas.length, 1);
  assert.equal((await get('/appointments')).appointments.find((row) => row.id === visit.id).client_alert, null);
});
