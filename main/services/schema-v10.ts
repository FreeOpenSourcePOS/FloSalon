/**
 * v10: client health, patch tests, colour formulas and the prepaid ledger. See docs/design/repeat-visits.md 8.
 * Only additions, so every total stays as it was. db.ts runs this in one transaction, with foreign keys off.
 */
import type Database from 'better-sqlite3';
import { PATCH_TEST_RESULTS } from '../../shared/client-types';
import { PLAN_KINDS, PREPAID_ENTRY_REASONS, PREPAID_KINDS, PREPAID_STATUSES, TAX_TIMINGS, VALID_UNITS } from '../../shared/prepaid-types';

const oneOf = (column: string, values: readonly string[]) => `CHECK (${column} IN (${values.map((value) => `'${value}'`).join()}))`;

export function migrateToV10(db: Database.Database): void {
  const addColumn = (table: string, column: string, definition: string) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((existing) => existing.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  // Clients are not referenced by a foreign key anywhere, so not here either.
  db.exec(`
    CREATE TABLE IF NOT EXISTS client_health (
      customer_id TEXT PRIMARY KEY,
      allergies TEXT,
      health_notes TEXT,
      guardian_name TEXT,
      consent_at TEXT,
      consent_by TEXT,
      withdrawn_at TEXT,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );
    CREATE TABLE IF NOT EXISTS patch_tests (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      tested_at TEXT NOT NULL,
      result TEXT NOT NULL DEFAULT 'pending' ${oneOf('result', PATCH_TEST_RESULTS)},
      valid_until TEXT,
      note TEXT,
      recorded_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (category_id) REFERENCES categories(id)
    );
    CREATE INDEX IF NOT EXISTS idx_patch_tests_client ON patch_tests(customer_id, category_id, tested_at);
    CREATE TABLE IF NOT EXISTS colour_formulas (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      appointment_id TEXT,
      category_id TEXT, -- of the service, so that a renamed service keeps its formulas
      service_name TEXT NOT NULL,
      formula TEXT NOT NULL,
      staff_id TEXT,
      business_date TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (appointment_id) REFERENCES appointments(id),
      FOREIGN KEY (category_id) REFERENCES categories(id),
      FOREIGN KEY (staff_id) REFERENCES staff(id)
    );
    CREATE INDEX IF NOT EXISTS idx_colour_formulas_client ON colour_formulas(customer_id, business_date);
    CREATE TABLE IF NOT EXISTS prepaid_plans (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL ${oneOf('kind', PLAN_KINDS)},
      product_id TEXT NOT NULL,
      name TEXT NOT NULL,
      price REAL NOT NULL DEFAULT 0,
      valid_count INTEGER,
      valid_unit TEXT ${oneOf('valid_unit', VALID_UNITS)},
      groups TEXT NOT NULL DEFAULT '[]',
      services_percent REAL NOT NULL DEFAULT 0,
      products_percent REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (product_id) REFERENCES products(id)
    );
    CREATE TABLE IF NOT EXISTS prepaid (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL ${oneOf('kind', PREPAID_KINDS)},
      plan_id TEXT,
      code TEXT UNIQUE,
      customer_id TEXT,
      buyer_customer_id TEXT,
      receiver_name TEXT,
      name TEXT NOT NULL,
      terms TEXT NOT NULL DEFAULT '{}',
      price REAL NOT NULL DEFAULT 0,
      tax_at TEXT NOT NULL ${oneOf('tax_at', TAX_TIMINGS)},
      status TEXT NOT NULL DEFAULT 'pending' ${oneOf('status', PREPAID_STATUSES)},
      starts_on TEXT,
      ends_on TEXT,
      sale_order_item_id INTEGER,
      sale_bill_id INTEGER,
      replaced_by TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (plan_id) REFERENCES prepaid_plans(id)
    );
    CREATE INDEX IF NOT EXISTS idx_prepaid_customer ON prepaid(customer_id);
    CREATE INDEX IF NOT EXISTS idx_prepaid_buyer ON prepaid(buyer_customer_id);
    CREATE INDEX IF NOT EXISTS idx_prepaid_sale ON prepaid(sale_order_item_id);
    CREATE TABLE IF NOT EXISTS prepaid_people (
      prepaid_id TEXT NOT NULL,
      customer_id TEXT NOT NULL,
      PRIMARY KEY (prepaid_id, customer_id),
      FOREIGN KEY (prepaid_id) REFERENCES prepaid(id)
    );
    CREATE TABLE IF NOT EXISTS prepaid_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      prepaid_id TEXT NOT NULL,
      group_index INTEGER,
      sessions INTEGER NOT NULL DEFAULT 0,
      amount REAL NOT NULL DEFAULT 0,
      base REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL ${oneOf('reason', PREPAID_ENTRY_REASONS)},
      bill_id INTEGER,
      order_item_id INTEGER,
      refund_id INTEGER,
      business_date TEXT NOT NULL,
      at TEXT NOT NULL,
      created_by TEXT,
      note TEXT,
      client_request_id TEXT UNIQUE,
      FOREIGN KEY (prepaid_id) REFERENCES prepaid(id)
    );
    CREATE INDEX IF NOT EXISTS idx_prepaid_entries_holding ON prepaid_entries(prepaid_id);
    CREATE INDEX IF NOT EXISTS idx_prepaid_entries_item ON prepaid_entries(order_item_id);
    CREATE INDEX IF NOT EXISTS idx_prepaid_entries_date ON prepaid_entries(business_date);
  `);
  addColumn('products', 'sells', `TEXT ${oneOf('sells', PREPAID_KINDS)}`);
  for (const column of ['patch_test_valid_days', 'patch_test_wait_hours']) addColumn('categories', column, 'INTEGER');
  addColumn('order_items', 'prepaid_id', 'TEXT');
  addColumn('order_items', 'prepaid_group', 'INTEGER');
  for (const column of ['prepaid_cover', 'member_discount']) addColumn('order_items', column, 'REAL NOT NULL DEFAULT 0');
  addColumn('customers', 'erased_at', 'TEXT');
  db.prepare("UPDATE settings SET value = '10' WHERE key = 'schema_version'").run();
}
