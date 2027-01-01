/**
 * v12: stock with its history. See docs/design/stock-reports-phones.md 1.
 * Only additions. db.ts runs this in one transaction, with foreign keys off.
 */
import type Database from 'better-sqlite3';
import { COUNT_STATUSES, PURCHASE_STATUSES, STOCK_REASONS } from '../../shared/stock-types';
import { storeContext } from './store-context';

/** A database that is not set up yet has no country, and so no time zone. */
function businessDay(): string {
  try {
    return storeContext().today;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

const oneOf = (column: string, values: readonly string[]) => `CHECK (${column} IN (${values.map((value) => `'${value}'`).join()}))`;

/** The tables, children first. */
export const STOCK_TABLES = [
  'stock_moves', 'stock_count_lines', 'stock_counts', 'stock_purchase_lines', 'stock_purchases', 'suppliers',
];

/**
 * An `opening` row for what is on hand of each product that has no rows yet, so that the rows of a product add up
 * to its quantity. Used by the migration, and after importing a file from before stock had a history.
 */
export function writeOpeningStock(db: Database.Database): void {
  db.exec('UPDATE products SET stock_quantity = ROUND(stock_quantity, 3) WHERE stock_quantity != ROUND(stock_quantity, 3)');
  db.prepare(`INSERT INTO stock_moves (product_id, quantity, balance, reason, unit_cost, business_date, at)
    SELECT id, stock_quantity, stock_quantity, 'opening', cost, ?, ? FROM products p
    WHERE stock_quantity != 0 AND NOT EXISTS (SELECT 1 FROM stock_moves m WHERE m.product_id = p.id)`)
    .run(businessDay(), new Date().toISOString());
}

export function migrateToV12(db: Database.Database): void {
  // Products, tickets and people are not referenced by a foreign key: their rows outlive them.
  db.exec(`
    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT,
      note TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stock_purchases (
      id TEXT PRIMARY KEY,
      number TEXT NOT NULL UNIQUE,
      supplier_id TEXT,
      invoice_number TEXT,
      date TEXT NOT NULL,
      note TEXT,
      total REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'received' ${oneOf('status', PURCHASE_STATUSES)},
      client_request_id TEXT NOT NULL UNIQUE,
      created_by TEXT,
      created_at TEXT NOT NULL,
      undone_by TEXT,
      undone_at TEXT,
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
    );
    CREATE INDEX IF NOT EXISTS idx_stock_purchases_date ON stock_purchases(date);
    CREATE TABLE IF NOT EXISTS stock_purchase_lines (
      id TEXT PRIMARY KEY,
      purchase_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      product_name TEXT NOT NULL,
      quantity REAL NOT NULL CHECK (quantity > 0),
      unit_cost REAL NOT NULL CHECK (unit_cost >= 0),
      FOREIGN KEY (purchase_id) REFERENCES stock_purchases(id)
    );
    CREATE INDEX IF NOT EXISTS idx_stock_purchase_lines ON stock_purchase_lines(purchase_id);
    CREATE TABLE IF NOT EXISTS stock_counts (
      id TEXT PRIMARY KEY,
      category_id TEXT,
      status TEXT NOT NULL DEFAULT 'open' ${oneOf('status', COUNT_STATUSES)},
      note TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      finished_by TEXT,
      finished_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_counts_open ON stock_counts(status) WHERE status = 'open';
    CREATE TABLE IF NOT EXISTS stock_count_lines (
      count_id TEXT NOT NULL,
      product_id TEXT NOT NULL,
      product_name TEXT NOT NULL,
      expected REAL NOT NULL,
      counted REAL NOT NULL CHECK (counted >= 0),
      counted_by TEXT,
      counted_at TEXT NOT NULL,
      PRIMARY KEY (count_id, product_id),
      FOREIGN KEY (count_id) REFERENCES stock_counts(id)
    );
    CREATE TABLE IF NOT EXISTS stock_moves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id TEXT NOT NULL,
      quantity REAL NOT NULL CHECK (quantity != 0),
      balance REAL NOT NULL,
      reason TEXT NOT NULL ${oneOf('reason', STOCK_REASONS)},
      unit_cost REAL,
      order_id INTEGER,
      refund_id INTEGER,
      purchase_id TEXT,
      count_id TEXT,
      note TEXT,
      business_date TEXT NOT NULL,
      at TEXT NOT NULL,
      created_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_stock_moves_product ON stock_moves(product_id, id);
    CREATE INDEX IF NOT EXISTS idx_stock_moves_date ON stock_moves(business_date);
    CREATE INDEX IF NOT EXISTS idx_stock_moves_count ON stock_moves(count_id) WHERE count_id IS NOT NULL;
  `);
  writeOpeningStock(db);
  db.prepare("UPDATE settings SET value = '12' WHERE key = 'schema_version'").run();
}
