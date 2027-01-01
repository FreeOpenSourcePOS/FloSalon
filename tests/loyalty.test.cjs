// Loyalty points: docs/design/money.md 2.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { backfillMoney } = require('../dist/main/services/money-backfill');

let app, asCashier;
before(async () => {
  app = await startApp();
  ok(await app.call('POST', '/staff', { name: 'Desk', email: 'desk@example.com', password: 'some-pass', role: 'cashier' }));
  asCashier = ok(await app.call('POST', '/auth/login', { email: 'desk@example.com', password: 'some-pass' }, '')).access_token;
});
after(() => app.close());

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const settings = async (values) => ok(await app.call('PUT', '/settings/loyalty',
  { loyalty_enabled: true, loyalty_points_per_rs: 0.1, loyalty_redeem_value: 1, loyalty_expiry_days: 365, ...values }));
const client = async () => ok(await app.call('POST', '/customers', { name: 'Priya' })).customer.id;
const wallet = async (id) => ok(await app.call('GET', `/customers/${id}/wallet`));
const entries = (id) => sql('SELECT reason, points FROM loyalty_ledger WHERE customer_id = ? ORDER BY id').all(id)
  .map((row) => [row.reason, row.points]);
const adjust = (id, points, reason = 'test', as) => app.call('POST', `/customers/${id}/points`, { points, reason }, as);
const copyIsSum = () => assert.deepEqual(sql(`SELECT c.id FROM customers c WHERE c.loyalty_points !=
  (SELECT COALESCE(SUM(points), 0) FROM loyalty_ledger l WHERE l.customer_id = c.id)`).all(), []);

/** A bill of `total`, unpaid. */
async function bill(customer, total, quantity = 1) {
  const { product } = ok(await app.call('POST', '/products', { name: `Item ${total}`, price: total / quantity }));
  const { order } = ok(await app.call('POST', '/orders', { customer_id: customer, items: [{ product_id: product.id, quantity }] }));
  return ok(await app.call('POST', '/bills/generate', { order_id: order.id })).bill;
}
const pay = (row, method, amount) => app.call('POST', `/bills/${row.id}/payment`, { method, amount });
const paid = async (row, ...payments) => {
  let result;
  for (const [method, amount] of payments.length ? payments : [['cash']]) result = ok(await pay(row, method, amount));
  return result;
};

test('points are off until the salon turns them on, and start at 1%', async () => {
  const defaults = ok(await app.call('GET', '/settings/loyalty'));
  assert.deepEqual([defaults.loyalty_enabled, defaults.loyalty_points_per_rs, defaults.loyalty_redeem_value], [false, 0.01, 1]);
  const id = await client();
  assert.equal((await paid(await bill(id, 1000))).points_earned, 0);
  assert.equal((await wallet(id)).balance, 0);
  for (const bad of [{ loyalty_redeem_value: 0 }, { loyalty_points_per_rs: -1 }, { loyalty_expiry_days: 1.5 }]) {
    assert.equal((await app.call('PUT', '/settings/loyalty', bad)).status, 400, JSON.stringify(bad));
  }
});

test('a paid bill earns once, rounded down, and never without a client', async () => {
  await settings();
  const id = await client();
  const row = await bill(id, 1009);
  assert.equal(ok(await pay(row, 'cash', 500)).points_earned, undefined);
  assert.equal((await paid(row)).points_earned, 100);
  assert.deepEqual(entries(id), [['earn', 100]]);
  const before = sql('SELECT COUNT(*) AS n FROM loyalty_ledger').get().n;
  await paid(await bill(null, 1000));
  assert.equal(sql('SELECT COUNT(*) AS n FROM loyalty_ledger').get().n, before);
  copyIsSum();
});

test('points pay at most what they are worth, and what they pay earns nothing', async () => {
  await settings();
  const id = await client();
  await paid(await bill(id, 1000));
  const row = await bill(id, 200);
  const tooMuch = await pay(row, 'wallet', 101);
  assert.equal(tooMuch.status, 400);
  const result = await paid(row, ['wallet', 60], ['cash']);
  assert.equal(result.points_earned, 14);
  assert.equal((await wallet(id)).balance, 54);

  // Spending goes on with earning off, and a part of a point is a whole one.
  await settings({ loyalty_enabled: false, loyalty_redeem_value: 0.3 });
  assert.equal((await wallet(id)).worth, 16.2);
  await paid(await bill(id, 10), ['wallet', 1], ['cash']);
  assert.equal((await wallet(id)).balance, 50);
  copyIsSum();
});

test('the oldest points are used first, and what runs out is written down', async () => {
  await settings();
  const id = await client();
  ok(await adjust(id, 30));
  ok(await adjust(id, 50));
  ok(await adjust(id, 50));
  const lots = sql('SELECT id FROM loyalty_ledger WHERE customer_id = ? ORDER BY id').all(id);
  const expireAt = (lot, at) => sql('UPDATE loyalty_ledger SET expires_at = ? WHERE id = ?').run(at, lots[lot].id);
  expireAt(0, '2020-01-01T00:00:00.000Z');
  expireAt(1, '2090-01-01T00:00:00.000Z');
  expireAt(2, '2091-01-01T00:00:00.000Z');
  assert.equal((await wallet(id)).balance, 100);
  await paid(await bill(id, 60), ['wallet', 60]);
  assert.deepEqual((await wallet(id)).next_expiry, { points: 40, at: '2091-01-01T00:00:00.000Z' });

  await new Promise((resolve) => setTimeout(resolve, 5));
  expireAt(2, new Date().toISOString());
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await wallet(id)).balance, 0);
  assert.equal((await wallet(id)).balance, 0);
  assert.deepEqual(entries(id).slice(3), [['expire', -30], ['redeem', -60], ['expire', -40]]);
  copyIsSum();
});

const refund = async (row, quantity, back) => {
  const line = sql('SELECT id FROM order_items WHERE order_id = ?').get(row.order_id).id;
  return ok(await app.call('POST', '/refunds', {
    bill_id: row.id, client_request_id: crypto.randomUUID(), reason: 'not_satisfied',
    lines: [{ order_item_id: line, quantity }], back: back.map(([method, amount]) => ({ method, amount })),
  }));
};

test('part refunds give points back and take points away, adding up exactly', async () => {
  await settings();
  const id = await client();
  ok(await adjust(id, 100));
  const row = await bill(id, 999, 3);
  await paid(row, ['wallet', 100], ['cash']);
  assert.equal((await wallet(id)).balance, 89);

  await refund(row, 1, [['wallet', 33], ['cash', 300]]);
  await refund(row, 1, [['wallet', 33], ['cash', 300]]);
  await refund(row, 1, [['wallet', 34], ['cash', 299]]);
  assert.deepEqual(entries(id).slice(3), [
    ['give_back', 33], ['take_back', -29], ['give_back', 33], ['take_back', -30], ['give_back', 34], ['take_back', -30],
  ]);
  assert.equal((await wallet(id)).balance, 100);
  copyIsSum();
});

test('a balance goes below zero when what is taken back was already spent', async () => {
  await settings();
  const id = await client();
  const first = await bill(id, 1000);
  await paid(first);
  await paid(await bill(id, 100), ['wallet', 100]);
  await refund(first, 1, [['cash', 1000]]);
  const held = await wallet(id);
  assert.deepEqual([held.balance, held.worth, held.next_expiry], [-100, 0, null]);
  assert.equal((await pay(await bill(id, 10), 'wallet', 1)).status, 400);
  await paid(await bill(id, 1500));
  assert.equal((await wallet(id)).balance, 50);
  copyIsSum();
});

test('correcting a payment to or from points keeps the ledger right', async () => {
  await settings();
  const id = await client();
  ok(await adjust(id, 200));
  const row = await bill(id, 100);
  await paid(row);
  const correct = async (to, target = row) => {
    const { payments } = ok(await app.call('GET', `/bills/${target.id}/payments`));
    return app.call('POST', `/bills/${target.id}/payments/${payments.find((entry) => entry.stands).id}/correct`, { reason: 'wrong', ...to });
  };
  ok(await correct({ method: 'wallet' }));
  assert.equal((await wallet(id)).balance, 100);
  ok(await correct({ method: 'card' }));
  assert.equal((await wallet(id)).balance, 210);

  const part = await bill(id, 500);
  ok(await pay(part, 'wallet', 50));
  ok(await correct({ remove: true }, part));
  assert.equal((await wallet(id)).balance, 210);

  const dear = await bill(id, 1000);
  await paid(dear);
  ok(await adjust(id, -250));
  assert.equal((await correct({ method: 'wallet' }, dear)).status, 400);
  assert.equal((await wallet(id)).balance, 60);
  copyIsSum();
});

test('a change by hand needs a reason and a manager, and Check points puts the copy right', async () => {
  const id = await client();
  assert.equal((await adjust(id, 10, 'gift', asCashier)).status, 403);
  assert.equal((await adjust(id, 10, ' ')).status, 400);
  assert.equal((await adjust(id, 1.5)).status, 400);
  assert.equal((await adjust(id, -1)).status, 400);
  assert.equal(ok(await adjust(id, 10, 'gift')).balance, 10);
  assert.equal(ok(await app.call('GET', `/customers/${id}/wallet`, undefined, asCashier)).balance, 10);

  sql('UPDATE customers SET loyalty_points = 999 WHERE id = ?').run(id);
  assert.deepEqual(ok(await app.call('POST', `/customers/${id}/points/check`)), { balance: 10, was: 999 });
  assert.deepEqual(sql("SELECT action FROM audit_log WHERE entity_id = ? ORDER BY rowid").all(id).map((row) => row.action),
    ['points.adjusted', 'points.checked']);
  copyIsSum();
});

test('entries from before the upgrade still count and can be spent', async () => {
  await settings();
  const id = await client();
  sql("INSERT INTO loyalty_ledger (customer_id, type, amount) VALUES (?, 'credit', 100), (?, 'debit', 30)").run(id, id);
  backfillMoney(app.db.getDatabase());
  assert.equal((await wallet(id)).balance, 70);
  await paid(await bill(id, 70), ['wallet', 70]);
  assert.equal((await wallet(id)).balance, 0);
  copyIsSum();
});
