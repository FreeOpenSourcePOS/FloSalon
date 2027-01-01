// A salon at schema 8 moves to 9: payments and points as rows, new roles. Nothing that was there changes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { toV8 } = require('./helpers/v8.cjs');

let app, token, billId, openOrder, paidOrder, snapshot;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = () => app.db.getDatabase();
const all = (query, ...params) => sql().prepare(query).all(...params);
const reopen = () => { app.db.closeDatabase(); app.db.initDatabase(); };
const TABLES = ['users', 'orders', 'order_items', 'bills', 'loyalty_ledger', 'customers', 'products', 'staff'];
const dump = (database) => Object.fromEntries(TABLES.map((table) => [table, database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));

before(async () => {
  app = await startApp();
  ok(await app.call('POST', '/staff', { name: 'Mina', email: 'mina@example.com', password: 'mina-pass', role: 'stylist' }));
  token = ok(await app.call('POST', '/auth/login', { identifier: 'mina@example.com', password: 'mina-pass' }, '')).access_token;
  const mina = all("SELECT id FROM users WHERE role = 'stylist'")[0].id;

  const sell = async () => {
    const { order } = ok(await app.call('POST', '/orders', { items: [{ product_id: 'prod-1', performed_by_user_id: mina }] }));
    return { order, bill: ok(await app.call('POST', '/bills/generate', { order_id: order.id })).bill };
  };
  const paid = await sell();
  paidOrder = paid.order.id;
  billId = paid.bill.id;
  ok(await app.call('POST', `/bills/${billId}/payment`, { method: 'card', amount: 100, transaction_id: 'ref-1' }));
  ok(await app.call('POST', `/bills/${billId}/payment`, { method: 'cash' }));
  openOrder = (await sell()).order.id;

  sql().exec(`
    -- Paid, but with a list that cannot be read, and one that the old fault wrote twice.
    INSERT INTO bills (bill_number, order_id, total, paid_amount, payment_status, payment_details, paid_at)
      VALUES ('OLD-1', ${paidOrder}, 50, 50, 'paid', 'garbage', '2026-01-05 10:00:00');
    INSERT INTO bills (bill_number, order_id, total, paid_amount, payment_status, payment_details, paid_at)
      VALUES ('OLD-2', ${paidOrder}, 20, 20, 'paid',
        '{"method":"upi","amount":20,"timestamp":"2026-01-06T10:00:00.000Z"},{"method":"upi","amount":20,"timestamp":"2026-01-06T10:00:00.000Z"}',
        '2026-01-06 10:00:00');
    -- Ledger amounts are money; a point is worth 0.5 here.
    INSERT INTO settings (key, value) VALUES ('loyalty_redeem_value', '0.5');
    INSERT INTO customers (id, name, loyalty_points) VALUES ('c-ledger', 'Ledger only', 0), ('c-both', 'Both', 300), ('c-saved', 'Saved only', 40);
    INSERT INTO loyalty_ledger (customer_id, type, amount) VALUES ('c-ledger', 'credit', 100), ('c-ledger', 'debit', 30), ('c-both', 'credit', 100);
  `);
  toV8(sql());
  snapshot = dump(sql());
});
after(() => app.close());

test('a failed migration leaves the version 8 file as it was', () => {
  // In the way of an index, well after `users` was rebuilt.
  sql().exec('CREATE TABLE refunds (x)');
  assert.throws(reopen, /bill_id/);
  app.db.closeDatabase();

  const Database = require('better-sqlite3');
  const file = new Database(app.db.getDbPath());
  assert.equal(file.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get().value, '8');
  assert.deepEqual(dump(file), snapshot);
  assert.equal(file.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('payments', 'users_new')").get(), undefined);
  file.exec('DROP TABLE refunds');
  file.close();
});

test('nothing that was there changes value', () => {
  app.db.initDatabase();
  assert.equal(app.db.getSettingValue('schema_version'), String(app.db.SCHEMA_VERSION));
  const now = dump(sql());
  for (const table of TABLES) {
    for (const [index, old] of snapshot[table].entries()) {
      // The points copy is put right, and the broken payment list is repaired at start as before.
      for (const column of Object.keys(old).filter((name) => name !== 'loyalty_points')) {
        if (old.bill_number === 'OLD-2' && ['payment_details', 'updated_at'].includes(column)) continue;
        assert.deepEqual(now[table][index][column], old[column], `${table}.${column}`);
      }
    }
  }
  assert.deepEqual(sql().pragma('foreign_key_check'), []);
});

test('sign-ins stay, and the new roles can be given', async () => {
  assert.equal((await app.call('GET', '/auth/me', undefined, token)).status, 200);
  ok(await app.call('POST', '/auth/login', { identifier: 'mina@example.com', password: 'mina-pass' }, ''));
  assert.ok(all("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_users_phone'").length);
  for (const role of ['assistant', 'accountant']) {
    ok(await app.call('POST', '/staff', { name: role, email: `${role}@example.com`, password: 'some-pass', role }));
  }
  assert.throws(() => sql().prepare("UPDATE users SET role = 'other'").run(), /CHECK/);
});

test('each payment becomes a row that no day picks up', () => {
  const payments = all(`SELECT b.bill_number, p.kind, p.method, p.amount, p.transaction_id, p.cash_day_id, p.business_date
    FROM payments p JOIN bills b ON b.id = p.bill_id ORDER BY p.id`);
  const total = all('SELECT total FROM bills WHERE id = ?', billId)[0].total;
  assert.deepEqual(payments.map((p) => [p.method, p.amount]), [['card', 100], ['cash', total - 100], ['unknown', 50], ['upi', 20]]);
  assert.deepEqual([...new Set(payments.map((p) => `${p.kind} ${p.cash_day_id}`))], ['payment before']);
  assert.equal(payments[0].transaction_id, 'ref-1');
  assert.equal(payments[2].business_date, '2026-01-05');
});

test('ledger amounts become points, and nobody loses any', () => {
  const entries = (id) => all('SELECT points, reason, amount FROM loyalty_ledger WHERE customer_id = ? ORDER BY id', id)
    .map((row) => [row.reason, row.points, row.amount]);
  const balance = (id) => all('SELECT loyalty_points AS n FROM customers WHERE id = ?', id)[0].n;
  assert.deepEqual(entries('c-ledger'), [['earn', 200, 100], ['redeem', -60, 30]]);
  assert.equal(balance('c-ledger'), 140);
  assert.deepEqual(entries('c-both'), [['earn', 200, 100], ['opening', 100, 50]]);
  assert.equal(balance('c-both'), 300);
  assert.deepEqual(entries('c-saved'), [['opening', 40, 20]]);
  assert.equal(balance('c-saved'), 40);
});

test('list prices and staff of open tickets are filled', () => {
  assert.equal(all('SELECT 1 FROM order_items WHERE list_price IS NOT unit_price').length, 0);
  const assigned = all('SELECT i.order_id, s.share FROM order_item_staff s JOIN order_items i ON i.id = s.order_item_id');
  assert.deepEqual(assigned, [{ order_id: openOrder, share: 100 }]);
});

test('running the backfill again adds nothing', () => {
  const rows = () => ['payments', 'loyalty_ledger', 'order_item_staff', 'customers'].map((table) => all(`SELECT * FROM ${table}`));
  const old = rows();
  require('../dist/main/services/money-backfill').backfillMoney(sql());
  assert.deepEqual(rows(), old);
});
