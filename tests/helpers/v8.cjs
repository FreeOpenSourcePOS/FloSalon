// Turns the current database back into the shape of schema 8, keeping its data, so that migrating can be tested.
const { toV9 } = require('./v9.cjs');

const NEW_TABLES = [
  'payments', 'cash_days', 'cash_day_reports', 'cash_movements', 'expense_categories', 'refunds', 'refund_lines',
  'order_item_staff', 'commission_rules', 'commission_entries', 'tip_entries', 'payouts', 'audit_log',
];
const NEW_COLUMNS = {
  loyalty_ledger: ['points', 'reason', 'refund_id', 'created_by'],
  order_items: ['list_price', 'price_reason', 'price_changed_by', 'price_approved_by'],
  orders: ['discount_by', 'discount_approved_by'],
};

function toV8(live) {
  toV9(live);
  live.pragma('foreign_keys = OFF');
  for (const table of NEW_TABLES) live.exec(`DROP TABLE ${table}`);
  for (const [table, columns] of Object.entries(NEW_COLUMNS)) {
    for (const column of columns) live.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
  // The role check of before; only the four old roles can be in the table.
  const sql = live.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get().sql;
  const indexes = live.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'users' AND sql IS NOT NULL").all();
  live.exec(sql.replace(/,'assistant','accountant'/, '').replace(/^CREATE TABLE\s+"?users"?/, 'CREATE TABLE users_old'));
  live.exec('INSERT INTO users_old SELECT * FROM users; DROP TABLE users; ALTER TABLE users_old RENAME TO users;');
  for (const index of indexes) live.exec(index.sql);
  live.exec("UPDATE settings SET value = '8' WHERE key = 'schema_version'");
  live.pragma('foreign_keys = ON');
}

module.exports = { toV8 };
