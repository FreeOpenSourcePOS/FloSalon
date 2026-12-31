/**
 * v9: payments as rows, day opening and closing, refunds, commission, tips, payouts and the activity log. See
 * docs/design/money.md. Bills, their payment lists and the loyalty amounts stay as they were. db.ts runs this
 * in one transaction, with foreign keys off.
 */
import type Database from 'better-sqlite3';
import {
  CASH_DAY_STATUSES, CASH_MOVEMENT_KINDS, COMMISSION_KINDS, COMMISSION_TARGETS, EXPENSE_CATEGORY_KEYS, PAYMENT_KINDS, POINT_REASONS,
} from '../../shared/money-types';
import { ROLE_KEYS } from '../../shared/permissions';
import { backfillMoney } from './money-backfill';

const oneOf = (column: string, values: readonly string[]) => `CHECK (${column} IN (${values.map((value) => `'${value}'`).join()}))`;

const refuse = (name: string, change: string) => `CREATE TRIGGER ${name} BEFORE ${change} ON audit_log
  BEGIN SELECT RAISE(ABORT, 'The activity log cannot be changed'); END`;
/** The only triggers there are; a backup with any other is refused. */
export const AUDIT_TRIGGERS: Record<string, string> = {
  audit_log_no_update: refuse('audit_log_no_update', 'UPDATE'),
  audit_log_no_delete: refuse('audit_log_no_delete', 'DELETE'),
};

export function migrateToV9(db: Database.Database): void {
  const addColumn = (table: string, column: string, definition: string) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((existing) => existing.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  rebuildUsers(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_id INTEGER NOT NULL,
      refund_id INTEGER,
      kind TEXT NOT NULL ${oneOf('kind', PAYMENT_KINDS)},
      method TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      tip REAL NOT NULL DEFAULT 0,
      at TEXT NOT NULL,
      business_date TEXT NOT NULL,
      user_id TEXT,
      cash_day_id INTEGER, -- or 'before'
      transaction_id TEXT,
      note TEXT,
      client_request_id TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS idx_payments_bill ON payments(bill_id);
    CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(business_date);
    CREATE INDEX IF NOT EXISTS idx_payments_day ON payments(cash_day_id);

    CREATE TABLE IF NOT EXISTS cash_days (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      drawer_id TEXT NOT NULL DEFAULT 'main',
      number INTEGER NOT NULL,
      business_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' ${oneOf('status', CASH_DAY_STATUSES)},
      opened_at TEXT NOT NULL,
      opened_by TEXT NOT NULL,
      opening_float REAL NOT NULL DEFAULT 0,
      closed_at TEXT,
      closed_by TEXT,
      left_in_drawer REAL,
      counted TEXT,
      difference_reason TEXT,
      version INTEGER NOT NULL DEFAULT 1
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_days_open ON cash_days(drawer_id) WHERE status = 'open';
    CREATE TABLE IF NOT EXISTS cash_day_reports (
      cash_day_id INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      report TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      reopen_reason TEXT,
      PRIMARY KEY (cash_day_id, revision)
    );
    CREATE TABLE IF NOT EXISTS cash_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cash_day_id INTEGER,
      kind TEXT NOT NULL ${oneOf('kind', CASH_MOVEMENT_KINDS)},
      method TEXT NOT NULL DEFAULT 'cash',
      amount REAL NOT NULL,
      category_id INTEGER,
      note TEXT,
      payout_id INTEGER,
      business_date TEXT NOT NULL,
      at TEXT NOT NULL,
      user_id TEXT NOT NULL,
      voided_at TEXT,
      voided_by TEXT,
      void_reason TEXT,
      client_request_id TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS idx_cash_movements_day ON cash_movements(cash_day_id);
    CREATE TABLE IF NOT EXISTS expense_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT UNIQUE,
      name TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS refunds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL UNIQUE,
      bill_id INTEGER NOT NULL,
      order_id INTEGER NOT NULL,
      business_date TEXT NOT NULL,
      at TEXT NOT NULL,
      user_id TEXT NOT NULL,
      approved_by TEXT,
      reason TEXT NOT NULL,
      note TEXT,
      subtotal REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      tax_breakdown TEXT,
      round_off REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      tax_adjustable INTEGER NOT NULL DEFAULT 1,
      document TEXT NOT NULL,
      client_request_id TEXT NOT NULL UNIQUE
    );
    CREATE INDEX IF NOT EXISTS idx_refunds_bill ON refunds(bill_id);
    CREATE INDEX IF NOT EXISTS idx_refunds_date ON refunds(business_date);
    CREATE TABLE IF NOT EXISTS refund_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      refund_id INTEGER NOT NULL,
      order_item_id INTEGER NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0,
      taxable REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      tax_breakdown TEXT,
      restocked INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_refund_lines_refund ON refund_lines(refund_id);
    CREATE INDEX IF NOT EXISTS idx_refund_lines_item ON refund_lines(order_item_id);

    CREATE TABLE IF NOT EXISTS order_item_staff (
      order_item_id INTEGER NOT NULL,
      staff_id TEXT NOT NULL,
      share REAL NOT NULL,
      PRIMARY KEY (order_item_id, staff_id)
    );
    CREATE TABLE IF NOT EXISTS commission_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id TEXT,
      target TEXT NOT NULL ${oneOf('target', COMMISSION_TARGETS)},
      target_id TEXT,
      kind TEXT NOT NULL ${oneOf('kind', COMMISSION_KINDS)},
      value REAL NOT NULL,
      updated_at TEXT NOT NULL
    );
    -- NULLs are distinct in a plain unique index.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_commission_rules_who
      ON commission_rules(COALESCE(staff_id, ''), target, COALESCE(target_id, ''));
    CREATE TABLE IF NOT EXISTS commission_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id TEXT NOT NULL,
      bill_id INTEGER,
      order_item_id INTEGER,
      refund_id INTEGER,
      business_date TEXT NOT NULL,
      at TEXT NOT NULL,
      share REAL NOT NULL DEFAULT 100,
      base REAL NOT NULL DEFAULT 0,
      rule_kind TEXT,
      rule_value REAL,
      amount REAL NOT NULL,
      reason TEXT,
      payout_id INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_commission_entries_staff ON commission_entries(staff_id, business_date);
    CREATE INDEX IF NOT EXISTS idx_commission_entries_bill ON commission_entries(bill_id);
    CREATE TABLE IF NOT EXISTS tip_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_id INTEGER NOT NULL,
      bill_id INTEGER NOT NULL,
      staff_id TEXT NOT NULL,
      method TEXT NOT NULL,
      amount REAL NOT NULL,
      business_date TEXT NOT NULL,
      payout_id INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_tip_entries_staff ON tip_entries(staff_id, business_date);
    CREATE INDEX IF NOT EXISTS idx_tip_entries_bill ON tip_entries(bill_id);
    CREATE TABLE IF NOT EXISTS payouts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id TEXT NOT NULL,
      from_date TEXT NOT NULL,
      to_date TEXT NOT NULL,
      commission REAL NOT NULL DEFAULT 0,
      tips REAL NOT NULL DEFAULT 0,
      adjustments REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      method TEXT NOT NULL,
      paid_at TEXT NOT NULL,
      paid_by TEXT NOT NULL,
      cancelled_at TEXT,
      cancelled_by TEXT,
      cancel_reason TEXT,
      client_request_id TEXT UNIQUE
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      at TEXT NOT NULL,
      user_id TEXT,
      user_name TEXT,
      role TEXT,
      action TEXT NOT NULL,
      entity TEXT NOT NULL,
      entity_id TEXT,
      amount REAL,
      reason TEXT,
      approved_by TEXT,
      before TEXT,
      after TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_audit_log_at ON audit_log(at);
  `);
  for (const [name, sql] of Object.entries(AUDIT_TRIGGERS)) db.exec(`DROP TRIGGER IF EXISTS ${name}; ${sql}`);
  addColumn('loyalty_ledger', 'points', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('loyalty_ledger', 'reason', `TEXT ${oneOf('reason', POINT_REASONS)}`);
  addColumn('loyalty_ledger', 'refund_id', 'INTEGER');
  addColumn('loyalty_ledger', 'created_by', 'TEXT');
  addColumn('order_items', 'list_price', 'REAL');
  for (const column of ['price_reason', 'price_changed_by', 'price_approved_by']) addColumn('order_items', column, 'TEXT');
  for (const column of ['discount_by', 'discount_approved_by']) addColumn('orders', column, 'TEXT');

  const category = db.prepare('INSERT OR IGNORE INTO expense_categories (key, sort_order) VALUES (?, ?)');
  EXPENSE_CATEGORY_KEYS.forEach((key, index) => category.run(key, index));
  backfillMoney(db);
  db.prepare("UPDATE settings SET value = '9' WHERE key = 'schema_version'").run();
}

/** A CHECK cannot be altered, so `users` is made again with the new roles, keeping its columns, rows and indexes. */
function rebuildUsers(db: Database.Database): void {
  const schema = db.prepare("SELECT type, sql FROM sqlite_master WHERE tbl_name = 'users' AND sql IS NOT NULL").all() as { type: string; sql: string }[];
  const table = schema.find((entry) => entry.type === 'table')!.sql;
  const check = /CHECK\s*\(\s*role\s+IN\s*\([^)]*\)\s*\)/i;
  if (!check.test(table)) throw new Error('The users table is not as expected');
  db.exec(table.replace(check, oneOf('role', ROLE_KEYS)).replace(/^CREATE TABLE\s+"?users"?/i, 'CREATE TABLE users_new'));
  db.exec('INSERT INTO users_new SELECT * FROM users; DROP TABLE users; ALTER TABLE users_new RENAME TO users;');
  for (const entry of schema) if (entry.type !== 'table') db.exec(entry.sql);
}
