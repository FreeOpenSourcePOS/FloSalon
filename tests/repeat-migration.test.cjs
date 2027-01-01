// A salon at schema 9 is upgraded: client records and the prepaid ledger. Only additions, so nothing changes value.
// Schema 7 and the versions after it are taken to the newest by tests/staff-migration.test.cjs.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { toV9 } = require('./helpers/v9.cjs');

let app, snapshot, totals;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = () => app.db.getDatabase();
const reopen = () => { app.db.closeDatabase(); app.db.initDatabase(); };
const TABLES = ['users', 'staff', 'categories', 'products', 'customers', 'orders', 'order_items', 'bills', 'payments', 'loyalty_ledger'];
const dump = (database) => Object.fromEntries(TABLES.map((table) => [table, database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
const reports = async () => {
  const out = {};
  for (const route of ['daily-stats', 'summary', 'sales', 'staff-performance', 'top-services', 'register']) {
    out[route] = ok(await app.call('GET', `/reports/${route}`));
  }
  return out;
};

before(async () => {
  app = await startApp();
  const customer = ok(await app.call('POST', '/customers', { name: 'Tara' })).customer.id;
  const { order } = ok(await app.call('POST', '/orders', { customer_id: customer, items: [{ product_id: 'prod-1', quantity: 2 }] }));
  const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
  ok(await app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash' }));
  ok(await app.call('POST', '/orders', { items: [{ product_id: 'prod-1' }] }));
  totals = await reports();
  toV9(sql());
  snapshot = dump(sql());
});
after(() => app.close());

test('a failed migration leaves the version 9 file as it was', () => {
  // In the way of an index, after most tables were made.
  sql().exec('CREATE TABLE prepaid_entries (x)');
  assert.throws(reopen, /prepaid_id/);
  app.db.closeDatabase();

  const Database = require('better-sqlite3');
  const file = new Database(app.db.getDbPath());
  assert.equal(file.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get().value, '9');
  assert.deepEqual(dump(file), snapshot);
  assert.equal(file.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('client_health', 'prepaid')").get(), undefined);
  file.exec('DROP TABLE prepaid_entries');
  file.close();
});

test('every row and total stays, and the new columns are empty', async () => {
  app.db.initDatabase();
  assert.equal(app.db.getSettingValue('schema_version'), String(app.db.SCHEMA_VERSION));
  const now = dump(sql());
  for (const table of TABLES) {
    assert.equal(now[table].length, snapshot[table].length, table);
    for (const [index, old] of snapshot[table].entries()) {
      for (const column of Object.keys(old)) assert.deepEqual(now[table][index][column], old[column], `${table}.${column}`);
    }
  }
  for (const item of now.order_items) {
    assert.deepEqual([item.prepaid_id, item.prepaid_group, item.prepaid_cover, item.member_discount], [null, null, 0, 0]);
  }
  assert.ok(now.products.every((row) => row.sells === null));
  assert.ok(now.categories.every((row) => row.patch_test_valid_days === null && row.patch_test_wait_hours === null));
  assert.ok(now.customers.every((row) => row.erased_at === null));
  assert.deepEqual(sql().pragma('foreign_key_check'), []);
  assert.deepEqual(await reports(), totals);
});
