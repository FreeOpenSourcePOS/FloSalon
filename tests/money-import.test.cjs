// Export, import and restore with the v9 tables: there and back, older files, and a log that is only added to.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp } = require('./helpers/app.cjs');
const { toV8 } = require('./helpers/v8.cjs');

let app, owner;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = () => app.db.getDatabase();
const all = (table) => sql().prepare(`SELECT * FROM ${table}`).all().map((row) => JSON.stringify(row)).sort();
const audit = (action) => require('../dist/main/services/audit').audit({ userId: owner, action, entity: 'test' });
// Exporting and importing record themselves; tests/audit.test.cjs checks that.
const OWN = ['database.export', 'database.import'];
const actions = () => sql().prepare('SELECT action FROM audit_log').all().map((row) => row.action).filter((action) => !OWN.includes(action)).sort();
const log = () => all('audit_log').filter((row) => !OWN.some((action) => row.includes(action)));
const MONEY = ['payments', 'refunds', 'refund_lines', 'cash_days', 'cash_day_reports', 'cash_movements', 'expense_categories',
  'order_item_staff', 'commission_rules', 'commission_entries', 'tip_entries', 'payouts', 'loyalty_ledger'];

const sell = async () => {
  const { order } = ok(await app.call('POST', '/orders', { items: [{ product_id: 'prod-1' }] }));
  const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
  ok(await app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash' }));
};
const exported = async () => ok(await app.call('GET', '/db/export'));
const load = async (data) => ok(await app.call('POST', '/db/import', { data, overwrite: true }));

before(async () => {
  app = await startApp();
  owner = sql().prepare('SELECT id FROM users').get().id;
});
after(() => app.close());

test('an export carries the money rows there and back, and adds to the log without clearing it', async () => {
  const at = '2027-01-01T00:00:00.000Z';
  await sell();
  sql().exec(`
    INSERT INTO payments (bill_id, kind, method, amount, at, business_date) VALUES (1, 'payment', 'cash', 1, '${at}', '2027-01-01');
    INSERT INTO cash_days (number, business_date, opened_at, opened_by) VALUES (1, '2027-01-01', '${at}', '${owner}');
    INSERT INTO cash_day_reports VALUES (1, 1, '{}', '${at}', '${owner}', NULL);
    INSERT INTO cash_movements (cash_day_id, kind, amount, business_date, at, user_id) VALUES (1, 'in', 5, '2027-01-01', '${at}', '${owner}');
    INSERT INTO expense_categories (name) VALUES ('Flowers');
    INSERT INTO refunds (number, bill_id, order_id, business_date, at, user_id, reason, document, client_request_id)
      VALUES ('CN-270101-0001', 1, 1, '2027-01-01', '${at}', '${owner}', 'other', '{}', 'r1');
    INSERT INTO refund_lines (refund_id, order_item_id) VALUES (1, 1);
    INSERT INTO order_item_staff VALUES (1, '${owner}', 100);
    INSERT INTO commission_rules (target, kind, value, updated_at) VALUES ('services', 'percent', 10, '${at}');
    INSERT INTO commission_entries (staff_id, business_date, at, amount) VALUES ('${owner}', '2027-01-01', '${at}', 1);
    INSERT INTO tip_entries (payment_id, bill_id, staff_id, method, amount, business_date) VALUES (1, 1, '${owner}', 'cash', 1, '2027-01-01');
    INSERT INTO payouts (staff_id, from_date, to_date, method, paid_at, paid_by) VALUES ('${owner}', '2027-01-01', '2027-01-01', 'cash', '${at}', '${owner}');
    INSERT INTO loyalty_ledger (customer_id, type, amount, points, reason) VALUES ('c', 'credit', 1, 1, 'earn');
  `);
  audit('in-file');
  const data = await exported();
  const before = MONEY.map(all);
  assert.ok(before.every((rows) => rows.length));
  for (const table of MONEY) sql().exec(`DELETE FROM ${table}`);
  audit('since');
  await load(data);
  assert.deepEqual(MONEY.map(all), before);
  assert.deepEqual(actions(), ['in-file', 'since']);
  // The file also brings entries that are not here, as on another computer.
  data.data.audit_log.push({ ...data.data.audit_log[0], id: 'other', action: 'elsewhere' });
  await load(data);
  assert.deepEqual(actions(), ['elsewhere', 'in-file', 'since']);
});

test('the log cannot be changed or emptied', () => {
  assert.throws(() => sql().prepare("UPDATE audit_log SET action = 'x'").run(), /cannot be changed/);
  assert.throws(() => sql().prepare('DELETE FROM audit_log').run(), /cannot be changed/);
});

test('an export from before v9 replaces the money rows with ones made from its bills', async () => {
  const data = await exported();
  data.schema_version = '8';
  for (const table of MONEY.filter((name) => name !== 'loyalty_ledger')) delete data.data[table];
  delete data.data.audit_log;
  data.data.loyalty_ledger = [{ id: 9, customer_id: 'c', type: 'credit', amount: 4 }];
  for (const item of data.data.order_items) delete item.list_price;
  const kept = log();

  await load(data);
  const bill = sql().prepare('SELECT id, total FROM bills').get();
  assert.deepEqual(sql().prepare('SELECT bill_id, method, amount, cash_day_id FROM payments').all(),
    [{ bill_id: bill.id, method: 'cash', amount: bill.total, cash_day_id: 'before' }]);
  for (const table of ['refunds', 'cash_days', 'payouts', 'commission_entries', 'tip_entries']) assert.deepEqual(all(table), [], table);
  assert.equal(all('expense_categories').length, 7);
  assert.deepEqual(sql().prepare('SELECT points, reason FROM loyalty_ledger').all(), [{ points: 4, reason: 'earn' }]);
  assert.equal(sql().prepare('SELECT 1 FROM order_items WHERE list_price IS NULL').get(), undefined);
  assert.deepEqual(log(), kept);
});

test('a restore keeps the current log, adds the backup\'s and records itself', async () => {
  const file = path.join(path.dirname(app.db.getDbPath()), 'v9.db');
  await app.db.createBackup(file);
  audit('after-backup');
  const expected = [...actions(), 'database.restore'].sort();
  const result = app.db.restoreBackup(file, owner);
  assert.equal(result.success, true, result.error);
  assert.deepEqual(actions(), expected);
  assert.equal(sql().prepare("SELECT user_name FROM audit_log WHERE action = 'database.restore'").get().user_name, 'Asha');
  fs.rmSync(file);
});

test('a version 8 backup is restored and migrated, keeping the log', async () => {
  const file = path.join(path.dirname(app.db.getDbPath()), 'v8.db');
  const recorded = actions();
  const payments = sql().prepare('SELECT bill_id, amount FROM payments').all();
  toV8(sql());
  await app.db.createBackup(file);
  app.db.closeDatabase();
  app.db.initDatabase();
  // The log came back empty with the migration just now.
  for (const action of recorded) audit(action);
  const result = app.db.restoreBackup(file);
  assert.equal(result.success, true, result.error);
  assert.equal(result.backupSchemaVersion, 8);
  assert.deepEqual(sql().prepare('SELECT bill_id, amount FROM payments').all(), payments);
  assert.deepEqual(actions(), [...recorded, 'database.restore'].sort());
  fs.rmSync(file);
});

test('a backup with code of its own is refused', async () => {
  const { checkBackupFile } = require('../dist/main/services/backup-file');
  const file = path.join(path.dirname(app.db.getDbPath()), 'code.db');
  await app.db.createBackup(file);
  assert.equal(checkBackupFile(file), null);
  const Database = require('better-sqlite3');
  const copy = new Database(file);
  copy.exec('DROP TRIGGER audit_log_no_delete; CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN DELETE FROM users; END');
  copy.close();
  assert.ok(checkBackupFile(file));
  fs.rmSync(file);
});
