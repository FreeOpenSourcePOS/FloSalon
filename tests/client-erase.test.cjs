// Merging two cards and erasing one: every place that names a client, by id or by name.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app, asManager, mina, category;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const count = (query, ...values) => sql(`SELECT COUNT(*) AS n FROM ${query}`).get(...values).n;
const client = async (body) => ok(await app.call('POST', '/customers', body)).customer.id;
const row = (id) => sql('SELECT * FROM customers WHERE id = ?').get(id);
const AT = '2020-01-01T00:00:00.000Z';

/** Everything that can hang on a client: a paid visit, a group booking, health, points and prepaid. */
async function busy(name, phone, extra = {}) {
  const id = await client({ name, phone, email: `${name}@example.com`, notes: `${name} notes`, ...extra });
  const friend = await client({ name: `${name}-friend` });
  const book = async (customer_id, body) => ok(await app.call('POST', '/appointments', {
    customer_id, starts_at: '2099-05-04T10:00', notes: `${name} books`, book_anyway: true,
    lines: [{ service_id: 'prod-1', staff_id: mina }], ...body,
  })).appointment;
  const first = await book(id);
  const second = await book(friend, { group_with: first.id, one_ticket: true, notes: 'with a friend' });
  const { order } = ok(await app.call('POST', `/appointments/${first.id}/checkout`));
  const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
  ok(await app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash' }));
  ok(await app.call('PUT', `/clients/${id}/health`, { consent: true, allergies: `${name} allergy`, health_notes: '' }));
  ok(await app.call('POST', `/clients/${id}/patch-tests`, { category_id: category, tested_at: AT, result: 'passed' }));
  ok(await app.call('POST', `/clients/${id}/formulas`, { service_name: 'Colour', formula: `${name} mix` }));
  ok(await app.call('POST', `/customers/${id}/points`, { points: 40, reason: `${name} welcome` }));
  sql(`INSERT INTO prepaid (id, kind, customer_id, buyer_customer_id, receiver_name, name, tax_at, status, created_at, updated_at)
    VALUES (?, 'package', ?, ?, ?, 'Facials', 'sale', 'active', ?, ?)`).run(`held-${id}`, id, id, name, AT, AT);
  sql(`INSERT INTO prepaid_entries (prepaid_id, group_index, sessions, amount, base, reason, business_date, at, note)
    VALUES (?, 0, 3, 900, 900, 'sold', '2020-01-01', ?, ?)`).run(`held-${id}`, AT, `${name} paid`);
  sql(`INSERT INTO prepaid (id, kind, name, tax_at, status, created_at, updated_at)
    VALUES (?, 'package', 'Shared', 'sale', 'active', ?, ?)`).run(`shared-${id}`, AT, AT);
  sql('INSERT INTO prepaid_people (prepaid_id, customer_id) VALUES (?, ?)').run(`shared-${id}`, id);
  // The services were done, so that the bookings are no longer to come.
  sql("UPDATE appointments SET status = 'done' WHERE id IN (?, ?)").run(first.id, second.id);
  return { id, friend, first, second, order, bill };
}

const REFERENCES = [
  ['orders', 'customer_id'], ['bills', 'customer_id'], ['appointments', 'customer_id'], ['appointment_groups', 'payer_customer_id'],
  ['loyalty_ledger', 'customer_id'], ['client_health', 'customer_id'], ['patch_tests', 'customer_id'], ['colour_formulas', 'customer_id'],
  ['prepaid', 'customer_id'], ['prepaid', 'buyer_customer_id'], ['prepaid_people', 'customer_id'],
];
const refs = (id) => Object.fromEntries(REFERENCES.map(([table, column]) => [`${table}.${column}`, count(`${table} WHERE ${column} = ?`, id)]));

before(async () => {
  app = await startApp();
  for (let day = 0; day < 7; day++) {
    sql('INSERT OR REPLACE INTO opening_hours (weekday, opens, closes, closed) VALUES (?, ?, ?, 0)').run(day, '00:00', '00:00');
  }
  const add = async (name, role) => {
    const { staff } = ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role }));
    return [staff.id, ok(await app.call('POST', '/auth/login', { email: `${name}@example.com`, password: `${name}-pass` }, '')).access_token];
  };
  [mina] = await add('mina', 'stylist');
  [, asManager] = await add('boss', 'manager');
  category = sql("SELECT category_id AS id FROM products WHERE id = 'prod-1'").get().id;
  ok(await app.call('PUT', `/categories/${category}`, { patch_test_valid_days: 180 }));
});
after(() => app.close());

test('merging moves everything to the kept card', async () => {
  const kept = await client({ name: 'Keep', notes: 'kept note' });
  ok(await app.call('PUT', `/clients/${kept}/health`, { consent: true, allergies: 'kept allergy', health_notes: '' }));
  ok(await app.call('POST', `/customers/${kept}/points`, { points: 5, reason: 'x' }));
  const gone = await busy('Gone', '98765 22222');
  const before = refs(gone.id);
  assert.ok(Object.values(before).every((n) => n > 0), JSON.stringify(before));

  assert.equal((await app.call('POST', '/clients/merge', { keep_id: kept, merge_id: kept })).status, 400);
  assert.equal((await app.call('POST', '/clients/merge', { keep_id: kept, merge_id: 'nobody' })).status, 404);
  const { client: merged } = ok(await app.call('POST', '/clients/merge', { keep_id: kept, merge_id: gone.id }));
  assert.deepEqual([merged.name, merged.phone, merged.email, merged.notes], ['Keep', '+919876522222', 'Gone@example.com', 'kept note\nGone notes']);
  assert.equal(row(gone.id), undefined);
  assert.deepEqual(Object.values(refs(gone.id)).filter(Boolean), []);
  assert.equal(refs(kept)['prepaid_people.customer_id'], 1);
  assert.equal(sql('SELECT allergies FROM client_health WHERE customer_id = ?').get(kept).allergies, 'kept allergy\nGone allergy');
  assert.equal(row(kept).loyalty_points, sql('SELECT SUM(points) AS n FROM loyalty_ledger WHERE customer_id = ?').get(kept).n);
  assert.deepEqual(sql('SELECT customer_name AS name FROM appointments WHERE id = ?').get(gone.first.id), { name: 'Keep' });
  assert.equal(count("visit_events WHERE data LIKE '%' || ? || '%'", gone.id), 0);
  const log = sql("SELECT entity_id, before, after FROM audit_log WHERE action = 'client.merged'").get();
  assert.deepEqual([log.entity_id, log.before, JSON.parse(log.after)], [kept, null, { merged_id: gone.id }]);
});

test('erasing waits for unpaid tickets and coming appointments', async () => {
  const id = await client({ name: 'Open' });
  const { order } = ok(await app.call('POST', '/orders', { customer_id: id, items: [{ product_id: 'prod-1' }] }));
  const unpaid = await app.call('DELETE', `/customers/${id}`);
  assert.deepEqual([unpaid.status, unpaid.body.code], [409, 'unpaid_ticket']);
  ok(await app.call('PATCH', `/orders/${order.id}/status`, { status: 'cancelled', reason: 'mistake' }));
  const { appointment } = ok(await app.call('POST', '/appointments', {
    customer_id: id, starts_at: '2099-05-05T10:00', lines: [{ service_id: 'prod-1', staff_id: mina }], book_anyway: true,
  }));
  const coming = await app.call('DELETE', `/customers/${id}`);
  assert.deepEqual([coming.status, coming.body.code], [409, 'coming_appointment']);
  ok(await app.call('PATCH', `/appointments/${appointment.id}/status`, { status: 'cancelled', reason: 'client_left', version: appointment.version }));
  ok(await app.call('DELETE', `/customers/${id}`));
});

test('erasing empties every name and keeps the bills', async () => {
  const tara = await busy('Tara', '98765 33333');
  const bill = sql('SELECT * FROM bills WHERE id = ?').get(tara.bill.id);
  const items = () => sql('SELECT special_instructions AS text FROM order_items WHERE order_id = ? ORDER BY id').all(tara.order.id).map((i) => i.text);
  assert.deepEqual(items().sort(), ['Tara', 'Tara-friend']);

  const held = await app.call('DELETE', `/customers/${tara.id}`);
  assert.deepEqual([held.status, held.body.code], [409, 'has_balance']);
  assert.equal((await app.call('DELETE', `/customers/${tara.id}`, { cancel_balances: true }, asManager)).status, 403);
  assert.equal(row(tara.id).name, 'Tara');
  ok(await app.call('DELETE', `/customers/${tara.id}`, { cancel_balances: true }));

  const erased = row(tara.id);
  assert.deepEqual([erased.name, erased.phone, erased.email, erased.address, erased.notes, erased.loyalty_points],
    ['Erased client', null, null, null, null, 0]);
  assert.ok(erased.erased_at);
  for (const table of ['client_health', 'patch_tests', 'colour_formulas', 'prepaid_people']) {
    assert.equal(count(`${table} WHERE customer_id = ?`, tara.id), 0, table);
  }
  assert.equal(count('loyalty_ledger WHERE customer_id = ? AND description IS NOT NULL', tara.id), 0);
  assert.equal(sql('SELECT SUM(points) AS n FROM loyalty_ledger WHERE customer_id = ?').get(tara.id).n, 0);
  assert.deepEqual(sql('SELECT status, receiver_name FROM prepaid WHERE id = ?').get(`held-${tara.id}`), { status: 'cancelled', receiver_name: null });
  assert.deepEqual(sql(`SELECT SUM(sessions) AS sessions, SUM(amount) AS amount, COUNT(note) AS notes
    FROM prepaid_entries WHERE prepaid_id = ?`).get(`held-${tara.id}`), { sessions: 0, amount: 0, notes: 0 });
  const booked = sql('SELECT customer_name, customer_phone, notes FROM appointments WHERE id = ?').get(tara.first.id);
  assert.deepEqual(booked, { customer_name: 'Erased client', customer_phone: null, notes: null });
  assert.deepEqual(items().filter(Boolean), ['Tara-friend']);
  assert.deepEqual(sql('SELECT * FROM bills WHERE id = ?').get(tara.bill.id), bill);
  // Nothing left says their name or number, except the friend's own, named after them.
  for (const table of ['appointments', 'visit_events', 'orders', 'order_items']) {
    const left = JSON.stringify(sql(`SELECT * FROM ${table}`).all()).replaceAll('Tara-friend', '');
    assert.ok(!left.includes('Tara') && !left.includes('9876533333'), `${table}: ${left.match(/.{40}(Tara|9876533333).{20}/)?.[0]}`);
  }

  assert.equal(ok(await app.call('GET', '/customers?search=Erased')).data.length, 0);
  assert.equal(ok(await app.call('GET', '/customers/search?q=Erased')).customers.length, 0);
  assert.equal(ok(await app.call('GET', '/customers-search?q=Erased')).length, 0);
  for (const [method, path, body] of [
    ['DELETE', `/customers/${tara.id}`], ['PUT', `/customers/${tara.id}`, { name: 'Again' }],
    ['POST', `/customers/${tara.id}/points`, { points: 1, reason: 'x' }],
    ['PUT', `/clients/${tara.id}/health`, { consent: true, allergies: 'x' }],
    ['POST', `/clients/${tara.id}/formulas`, { service_name: 'x', formula: 'x' }],
    ['POST', '/clients/merge', { keep_id: tara.friend, merge_id: tara.id }],
  ]) {
    const res = await app.call(method, path, body);
    assert.deepEqual([res.status, res.body.code], [409, 'erased'], `${method} ${path}`);
  }
});

test('a paid tax invoice keeps the name and GSTIN', async () => {
  const firm = await busy('Firm', '98765 44444', { gstin: '29AAAAA0000A1Z5', address: 'Road 1' });
  ok(await app.call('DELETE', `/customers/${firm.id}`, { cancel_balances: true }));
  const kept = row(firm.id);
  assert.deepEqual([kept.name, kept.gstin, kept.phone, kept.address], ['Firm', '29AAAAA0000A1Z5', null, null]);
});
