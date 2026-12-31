import Database from 'better-sqlite3';
import * as path from 'path';
import { app } from 'electron';
import * as fs from 'fs';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';
import { normalizeBusinessDayStartTime } from '../shared/business-date';

export const SCHEMA_VERSION = 6;

let db: Database.Database;

export function getDbPath(): string {
  const userDataPath = app.isPackaged ? app.getPath('userData') : path.join(__dirname, '../../');
  return path.join(userDataPath, 'flosaloon.db');
}

function getBackupDir(): string {
  return path.join(app.getPath('userData'), 'backups');
}

export function initDatabase(): void {
  const dbPath = getDbPath();
  const backupDir = getBackupDir();

  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  console.log(`[DB] Opening database at: ${dbPath}`);
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = OFF');

  runMigrations();

  db.pragma('foreign_keys = ON');

  runStartupIntegrityCheck();
  autoRepairPaymentDetails();
}

export function withTxn<T>(fn: () => T): T {
  return db.transaction(fn)();
}

export function appendJsonArray(table: string, idColumn: string, idValue: any, column: string, value: any): void {
  const row = db.prepare(`SELECT ${column} AS v FROM ${table} WHERE ${idColumn} = ?`).get(idValue) as any;
  let arr: any[] = [];
  if (row && row.v) {
    try {
      const parsed = JSON.parse(row.v);
      arr = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      arr = [];
    }
  }
  arr.push(value);
  db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${idColumn} = ?`).run(JSON.stringify(arr), idValue);
}

function runStartupIntegrityCheck(): void {
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
    const bad = integrity.filter((r) => r.integrity_check !== 'ok');
    if (bad.length > 0) {
      console.error('[DB] ⚠ integrity_check issues:', bad.map((r) => r.integrity_check).join('; '));
    } else {
      console.log('[DB] integrity_check: ok');
    }

    const fkViolations = db.prepare('PRAGMA foreign_key_check').all() as any[];
    if (fkViolations.length > 0) {
      console.error(`[DB] ⚠ ${fkViolations.length} foreign-key violation(s):`, fkViolations.slice(0, 5));
    } else {
      console.log('[DB] foreign_key_check: clean');
    }
  } catch (err: any) {
    console.error('[DB] Startup integrity check failed:', err.message);
  }
}

function autoRepairPaymentDetails(): void {
  try {
    const rows = db.prepare(`SELECT id, payment_details, paid_amount FROM bills WHERE payment_details IS NOT NULL AND payment_details != ''`).all() as any[];
    const toFix: { id: number; value: string }[] = [];

    for (const row of rows) {
      try { JSON.parse(row.payment_details); continue; } catch {}

      const wrapped = '[' + String(row.payment_details).replace(/\}\s*,\s*\{/g, '},{') + ']';
      let parsed: any[];
      try { parsed = JSON.parse(wrapped); } catch { continue; }
      if (!Array.isArray(parsed)) continue;

      const deduped: any[] = [];
      for (const p of parsed) {
        const prev = deduped[deduped.length - 1];
        if (prev && prev.method === p.method && prev.amount === p.amount && prev.timestamp === p.timestamp) continue;
        deduped.push(p);
      }

      const dedupedSum = deduped.reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const rawSum = parsed.reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const chosen = Math.abs(dedupedSum - row.paid_amount) <= 0.02 ? deduped
                    : Math.abs(rawSum - row.paid_amount) <= 0.02 ? parsed : null;
      if (!chosen) continue;

      toFix.push({ id: row.id, value: JSON.stringify(chosen) });
    }

    if (toFix.length === 0) return;

    const stmt = db.prepare(`UPDATE bills SET payment_details = ?, updated_at = datetime('now') WHERE id = ?`);
    const tx = db.transaction((rows: { id: number; value: string }[]) => {
      for (const r of rows) stmt.run(r.value, r.id);
    });
    tx(toFix);
    console.log(`[DB] auto-repaired payment_details on ${toFix.length} bill(s)`);
  } catch (err: any) {
    console.error('[DB] autoRepairPaymentDetails failed:', err.message);
  }
}

export function getDatabase(): Database.Database {
  if (!db) throw new Error('Database not initialized');
  return db;
}

export function closeDatabase(): void {
  if (db) {
    db.close();
    console.log('[DB] Database closed');
  }
}

export async function createBackup(targetPath?: string): Promise<{ path: string; schemaVersion: number }> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = getBackupDir();

  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const backupPath = targetPath || path.join(backupDir, `flosaloon-backup-${timestamp}.db`);

  await db.backup(backupPath);

  const backupDb = new Database(backupPath);
  backupDb.exec(`CREATE TABLE IF NOT EXISTS _flo_meta (key TEXT PRIMARY KEY, value TEXT)`);

  const currentVersion = getCurrentSchemaVersion();
  backupDb.prepare(`INSERT OR REPLACE INTO _flo_meta (key, value) VALUES (?, ?)`).run('schema_version', String(currentVersion));
  backupDb.prepare(`INSERT OR REPLACE INTO _flo_meta (key, value) VALUES (?, ?)`).run('backup_created_at', new Date().toISOString());
  backupDb.prepare(`INSERT OR REPLACE INTO _flo_meta (key, value) VALUES (?, ?)`).run('app_version', app.getVersion());
  backupDb.close();

  console.log(`[DB] Backup created: ${backupPath} (schema v${currentVersion})`);
  return { path: backupPath, schemaVersion: currentVersion };
}

function getColumns(dbInstance: Database.Database, tableName: string): string[] {
  try {
    const columns = dbInstance.prepare(`PRAGMA table_info(${tableName})`).all() as { name: string }[];
    return columns.map(col => col.name);
  } catch {
    return [];
  }
}

function getTables(dbInstance: Database.Database): string[] {
  try {
    const tables = dbInstance.prepare(`
      SELECT name FROM sqlite_master WHERE type='table'
      AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_flo_meta'
    `).all() as { name: string }[];
    return tables.map(t => t.name);
  } catch {
    return [];
  }
}

export interface RestoreResult {
  success: boolean;
  mode: 'direct' | 'data_only' | 'full';
  backupSchemaVersion: number;
  currentSchemaVersion: number;
  tablesRestored: number;
  error?: string;
}

export function restoreBackup(backupPath: string, forceDirect: boolean = false): RestoreResult {
  const backupDb = new Database(backupPath, { readonly: true });
  const metaRow = backupDb.prepare(`SELECT value FROM _flo_meta WHERE key = 'schema_version'`).get() as { value: string } | undefined;
  const backupSchemaVersion = metaRow ? parseInt(metaRow.value, 10) : 0;
  backupDb.close();

  const currentDb = getDatabase();
  const currentVersion = getCurrentSchemaVersion();

  // An older backup is copied whole and migrated forward by initDatabase().
  if (forceDirect || (backupSchemaVersion > 0 && backupSchemaVersion <= currentVersion)) {
    const tablesRestored = getTables(currentDb).length;
    const error = replaceDatabaseFile(backupPath);
    if (error) return { success: false, mode: 'direct', backupSchemaVersion, currentSchemaVersion: currentVersion, tablesRestored: 0, error };
    notifyDatabaseReplaced();
    return { success: true, mode: 'direct', backupSchemaVersion, currentSchemaVersion: currentVersion, tablesRestored };
  }

  return dataOnlyRestore(backupPath, backupSchemaVersion, currentVersion);
}

/** Puts `source` in place of the database. If it cannot be opened, the current one comes back and the reason is returned. */
function replaceDatabaseFile(source: string): string | null {
  const dbPath = getDbPath();
  const previous = `${dbPath}.before-restore`;
  const incoming = `${dbPath}.restoring`;
  const install = (file: string) => {
    for (const suffix of ['-wal', '-shm']) fs.rmSync(dbPath + suffix, { force: true });
    fs.renameSync(file, dbPath);
    initDatabase();
  };
  let keepPrevious = false;
  try {
    fs.rmSync(previous, { force: true });
    fs.copyFileSync(source, incoming);
    db.prepare('VACUUM INTO ?').run(previous);
    closeDatabase();
    try {
      install(incoming);
      return null;
    } catch (error: any) {
      console.error('[DB] Restore failed, putting the previous database back:', error);
      keepPrevious = true;
      closeDatabase();
      install(previous);
      keepPrevious = false;
      return error.message;
    }
  } finally {
    fs.rmSync(incoming, { force: true });
    // If even the way back failed, this file is the only copy left.
    if (!keepPrevious) fs.rmSync(previous, { force: true });
  }
}

function dataOnlyRestore(backupPath: string, backupVersion: number, currentVersion: number): RestoreResult {
  const backupDb = new Database(backupPath, { readonly: true });
  const currentDb = getDatabase();

  const backupTables = getTables(backupDb);
  const currentTables = getTables(currentDb);
  const commonTables = backupTables.filter(t => currentTables.includes(t));
  let tablesRestored = 0;

  // SQLite refuses ATTACH inside a transaction, and foreign keys must be off while tables are swapped.
  currentDb.pragma('foreign_keys = OFF');
  currentDb.prepare('ATTACH DATABASE ? AS backup').run(backupPath);
  currentDb.exec('BEGIN IMMEDIATE');
  try {
    for (const tableName of commonTables) {
      const backupCols = getColumns(backupDb, tableName);
      const currentCols = getColumns(currentDb, tableName);
      const commonCols = backupCols.filter(c => currentCols.includes(c));
      if (commonCols.length === 0) continue;

      currentDb.exec(`DELETE FROM ${tableName}`);
      const colList = commonCols.join(', ');
      currentDb.exec(`INSERT INTO ${tableName} (${colList}) SELECT ${colList} FROM backup.${tableName}`);
      tablesRestored++;
    }
    currentDb.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_version', ?)").run(String(currentVersion));
    currentDb.exec('COMMIT');
    notifyDatabaseReplaced();
    return { success: true, mode: 'data_only', backupSchemaVersion: backupVersion, currentSchemaVersion: currentVersion, tablesRestored };
  } catch (error: any) {
    currentDb.exec('ROLLBACK');
    return { success: false, mode: 'data_only', backupSchemaVersion: backupVersion, currentSchemaVersion: currentVersion, tablesRestored: 0, error: error.message };
  } finally {
    currentDb.exec('DETACH DATABASE backup');
    currentDb.pragma('foreign_keys = ON');
    backupDb.close();
  }
}

export function getSchemaVersionFromBackup(backupPath: string): number {
  try {
    const backupDb = new Database(backupPath, { readonly: true });
    const metaRow = backupDb.prepare(`SELECT value FROM _flo_meta WHERE key = 'schema_version'`).get() as { value: string } | undefined;
    backupDb.close();
    return metaRow ? parseInt(metaRow.value, 10) : 0;
  } catch {
    return 0;
  }
}

function getCurrentSchemaVersion(): number {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get() as any;
    return row ? parseInt(row.value, 10) : 0;
  } catch {
    return 0;
  }
}

function runMigrations(): void {
  console.log('[DB] Running migrations...');

  db.exec(`CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);

  const currentVersion = getCurrentSchemaVersion();
  console.log(`[DB] Schema version: ${currentVersion} → ${SCHEMA_VERSION}`);

  if (currentVersion === 0) {
    createSchema();
    seedData();
  }
  if (currentVersion < 2) {
    db.transaction(migrateToV2)();
  }
  if (currentVersion < 3) {
    db.transaction(migrateToV3)();
  }
  if (currentVersion < 4) {
    db.transaction(migrateToV4)();
  }
  if (currentVersion < 5) {
    db.transaction(migrateToV5)();
  }
  if (currentVersion < 6) {
    db.transaction(migrateToV6)();
  }

  console.log('[DB] Migrations complete');
}

function addColumn(table: string, column: string, definition: string): void {
  if (!getColumns(db, table).includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

/** v2: staff phones and session revocation, tax packs, support tickets, printer profiles. */
function migrateToV2(): void {
  addColumn('users', 'phone', 'TEXT');
  addColumn('users', 'phone_country_code', 'TEXT');
  addColumn('users', 'tokens_valid_after', 'TEXT');

  addColumn('customers', 'gstin', 'TEXT');
  addColumn('customers', 'customer_state_code', 'TEXT');

  addColumn('products', 'tax_category_id', 'TEXT');
  for (const table of ['orders', 'order_items', 'bills']) addColumn(table, 'tax_snapshot', 'TEXT');

  addColumn('printers', 'profile_id', 'TEXT');
  addColumn('printers', 'columns', 'INTEGER');
  addColumn('printers', 'copies', 'INTEGER NOT NULL DEFAULT 1');
  addColumn('printers', 'cut_mode', "TEXT NOT NULL DEFAULT 'partial'");
  addColumn('printers', 'cash_drawer_enabled', 'INTEGER NOT NULL DEFAULT 0');

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone ON users(phone) WHERE phone IS NOT NULL;

    CREATE TABLE IF NOT EXISTS tax_packs (
      id TEXT NOT NULL,
      version TEXT NOT NULL,
      country TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'official',
      origin TEXT NOT NULL CHECK (origin IN ('bundled', 'signed', 'local')),
      pack_json TEXT NOT NULL,
      digest TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0,
      acknowledged_at TEXT,
      acknowledged_by TEXT,
      installed_at TEXT NOT NULL,
      activated_at TEXT,
      PRIMARY KEY (id, version)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tax_packs_active ON tax_packs(is_active) WHERE is_active = 1;

    CREATE TABLE IF NOT EXISTS support_ticket_outbox (
      client_ticket_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sending', 'delivered', 'failed')),
      support_code TEXT,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      delivered_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_support_ticket_outbox_retry
      ON support_ticket_outbox(status, next_attempt_at, created_at);
    CREATE INDEX IF NOT EXISTS idx_bills_paid_at ON bills(paid_at);
  `);

  // PINs were stored in plain text in v1.
  const pins = db.prepare("SELECT id, pin FROM users WHERE pin IS NOT NULL AND pin != ''").all() as { id: string; pin: string }[];
  const setPin = db.prepare('UPDATE users SET pin = ? WHERE id = ?');
  for (const row of pins) if (!row.pin.startsWith('$2')) setPin.run(bcrypt.hashSync(row.pin, 10), row.id);

  const setDefault = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  setDefault.run('language', 'en');
  setDefault.run('business_day_start_time', '00:00');
  setDefault.run('theme_accent', 'forest');
  setDefault.run('theme_mode', 'light');
  // v1 kept the receipt address and phone under two pairs of keys.
  for (const [from, to] of [['address', 'business_address'], ['phone', 'business_phone']]) {
    const old = db.prepare('SELECT value FROM settings WHERE key = ?').get(from) as { value: string } | undefined;
    setDefault.run(to, old?.value ?? '');
  }
  db.prepare("UPDATE settings SET value = '2' WHERE key = 'schema_version'").run();
}

/** v3: the appointment book. */
function migrateToV3(): void {
  db.exec(`
    -- starts_at is always ISO UTC with milliseconds, so it sorts and compares as text.
    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY,
      customer_id TEXT,
      customer_name TEXT NOT NULL,
      customer_phone TEXT,
      staff_id TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
      status TEXT NOT NULL DEFAULT 'booked'
        CHECK (status IN ('booked', 'arrived', 'completed', 'cancelled', 'no_show')),
      notes TEXT,
      order_id INTEGER,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (staff_id) REFERENCES users(id),
      FOREIGN KEY (order_id) REFERENCES orders(id)
    );
    CREATE INDEX IF NOT EXISTS idx_appointments_start ON appointments(starts_at);
    CREATE INDEX IF NOT EXISTS idx_appointments_staff_start ON appointments(staff_id, starts_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_order ON appointments(order_id) WHERE order_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS appointment_services (
      appointment_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      product_id TEXT NOT NULL,
      name TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL DEFAULT 0,
      price REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (appointment_id, sort_order),
      FOREIGN KEY (appointment_id) REFERENCES appointments(id)
    );
  `);
  db.prepare("UPDATE settings SET value = '3' WHERE key = 'schema_version'").run();
}

/** v4: green took the place of rose as the default colour, which every store had saved. */
function migrateToV4(): void {
  db.prepare("UPDATE settings SET value = 'forest' WHERE key = 'theme_accent' AND value = 'rose'").run();
  db.prepare("UPDATE settings SET value = '4' WHERE key = 'schema_version'").run();
}

/** v5: the owner's recovery PIN and the accepted terms. Services are no longer added before signup. */
function migrateToV5(): void {
  addColumn('users', 'recovery_pin_hash', 'TEXT');
  addColumn('users', 'terms_accepted_at', 'TEXT');
  addColumn('users', 'terms_version', 'TEXT');
  // An install nobody has signed up on still holds the services older versions added at first start.
  // Without users nobody can have changed them, and signup now asks what to start with.
  if (!db.prepare('SELECT 1 FROM users').get()) {
    db.exec(`DELETE FROM products WHERE id IN (${Array.from({ length: 12 }, (_, i) => `'prod-${i + 1}'`).join()});
      DELETE FROM categories WHERE id IN ('cat-1', 'cat-2', 'cat-3', 'cat-4', 'cat-5');`);
  }
  db.prepare("UPDATE settings SET value = '5' WHERE key = 'schema_version'").run();
}

/** v6: HSN/SAC codes. An order item keeps the code it was sold under. */
function migrateToV6(): void {
  for (const table of ['products', 'order_items']) addColumn(table, 'hsn_sac', 'TEXT');
  db.prepare("UPDATE settings SET value = '6' WHERE key = 'schema_version'").run();
}

function createSchema(): void {
  db.exec(`
    -- ── Master data ──────────────────────────────────────────────────────

    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      sort_order INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      parent_id TEXT,
      slug TEXT,
      color TEXT,
      icon TEXT,
      deleted_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      category_id TEXT,
      name TEXT NOT NULL,
      description TEXT,
      price REAL NOT NULL DEFAULT 0,
      cost REAL DEFAULT 0,
      sku TEXT,
      barcode TEXT,
      service_duration_minutes INTEGER DEFAULT 0,
      kind TEXT DEFAULT 'service' CHECK (kind IN ('service', 'retail')),
      is_active INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      track_inventory INTEGER DEFAULT 0,
      stock_quantity REAL DEFAULT 0,
      low_stock_threshold REAL DEFAULT 5,
      tax_type TEXT DEFAULT 'none',
      tax_rate REAL DEFAULT 0,
      cb_percent REAL DEFAULT 0,
      tags TEXT,
      deleted_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (category_id) REFERENCES categories(id)
    );

    CREATE TABLE IF NOT EXISTS addon_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      is_required INTEGER DEFAULT 0,
      min_selection INTEGER DEFAULT 0,
      max_selection INTEGER DEFAULT 1,
      is_active INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS addons (
      id TEXT PRIMARY KEY,
      addon_group_id TEXT NOT NULL,
      name TEXT NOT NULL,
      price REAL NOT NULL DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (addon_group_id) REFERENCES addon_groups(id)
    );

    CREATE TABLE IF NOT EXISTS addon_group_product (
      product_id TEXT NOT NULL,
      addon_group_id TEXT NOT NULL,
      PRIMARY KEY (product_id, addon_group_id)
    );

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      country_code TEXT DEFAULT '+91',
      address TEXT,
      loyalty_points INTEGER DEFAULT 0,
      notes TEXT,
      preferred_stylist_id TEXT,
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- ── Users ─────────────────────────────────────────────────────────────
    -- Roles: owner, manager, cashier, stylist

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE,
      password TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'cashier'
        CHECK (role IN ('owner', 'manager', 'cashier', 'stylist')),
      pin TEXT,
      category_ids TEXT,
      is_active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- ── Transactional ────────────────────────────────────────────────────

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT UNIQUE NOT NULL,
      customer_id TEXT,
      user_id TEXT,
      stylist_id TEXT,
      special_instructions TEXT,
      status TEXT DEFAULT 'pending',
      subtotal REAL DEFAULT 0,
      tax_amount REAL DEFAULT 0,
      tax_breakdown TEXT,
      discount_amount REAL DEFAULT 0,
      discount_type TEXT,
      discount_value REAL,
      discount_reason TEXT,
      round_off REAL DEFAULT 0,
      total REAL DEFAULT 0,
      in_service_at TEXT,
      completed_at TEXT,
      cancelled_at TEXT,
      cancellation_reason TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      product_id TEXT NOT NULL,
      product_name TEXT NOT NULL,
      product_sku TEXT,
      unit_price REAL NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      subtotal REAL NOT NULL,
      tax_amount REAL DEFAULT 0,
      tax_breakdown TEXT,
      tax_type TEXT,
      discount_amount REAL DEFAULT 0,
      total REAL NOT NULL,
      variant_selection TEXT,
      modifier_selection TEXT,
      addons TEXT,
      special_instructions TEXT,
      performed_by_user_id TEXT,
      status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id)
    );

    CREATE TABLE IF NOT EXISTS bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bill_number TEXT UNIQUE NOT NULL,
      order_id INTEGER NOT NULL,
      customer_id TEXT,
      subtotal REAL DEFAULT 0,
      tax_amount REAL DEFAULT 0,
      tax_breakdown TEXT,
      discount_amount REAL DEFAULT 0,
      discount_type TEXT,
      discount_value REAL,
      discount_reason TEXT,
      round_off REAL DEFAULT 0,
      total REAL DEFAULT 0,
      paid_amount REAL DEFAULT 0,
      balance REAL DEFAULT 0,
      payment_status TEXT DEFAULT 'unpaid',
      payment_details TEXT,
      paid_at TEXT,
      printed_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (order_id) REFERENCES orders(id)
    );

    CREATE TABLE IF NOT EXISTS loyalty_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id TEXT NOT NULL,
      bill_id INTEGER,
      type TEXT NOT NULL,
      amount REAL NOT NULL,
      description TEXT,
      expires_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- ── Config ────────────────────────────────────────────────────────────

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS printers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      connection_type TEXT NOT NULL CHECK (connection_type IN ('network', 'usb', 'webusb')),
      ip_address TEXT,
      port INTEGER DEFAULT 9100,
      usb_device_path TEXT,
      is_default INTEGER DEFAULT 0,
      paper_width TEXT DEFAULT '80mm',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- ── Indexes ───────────────────────────────────────────────────────────

    CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
    CREATE INDEX IF NOT EXISTS idx_products_active   ON products(is_active);
    CREATE INDEX IF NOT EXISTS idx_orders_status     ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_orders_created    ON orders(created_at);
    CREATE INDEX IF NOT EXISTS idx_orders_user       ON orders(user_id);
    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
    CREATE INDEX IF NOT EXISTS idx_bills_order       ON bills(order_id);
  `);
}

/** Base settings and the default printer. Services come from the choice made at signup (services/starting-data). */
function seedData(): void {
  const insert = (key: string, value: string) =>
    db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(key, value);

  insert('schema_version',       '1');
  insert('business_name',        'My Salon');
  insert('business_type',        'salon');
  insert('country',              'IN');
  insert('currency',             'INR');
  insert('currency_symbol',      '₹');
  insert('timezone',             'Asia/Kolkata');
  insert('address',              '');
  insert('phone',                '');
  insert('email',                '');
  insert('tax_registered',       'false');
  insert('gstin',                '');
  insert('state_code',           '');
  insert('tax_scheme',           'regular');
  insert('loyalty_expiry_days',  '365');
  insert('cloud_server_url',     '');
  insert('cloud_connected',      'false');

  // No default accounts: the first run creates the owner through /api/auth/setup/initialize.
  db.prepare(`INSERT OR IGNORE INTO printers (id, name, connection_type, paper_width, is_default) VALUES (?, ?, ?, ?, ?)`).run('printer-1', 'Thermal Printer', 'usb', '80mm', 1);

  console.log('[DB] Seed data loaded');
}

export function now(): string {
  return new Date().toISOString();
}

export function parseItemJson(item: any): any {
  const tryParse = (val: any) => {
    if (typeof val !== 'string') return val;
    try { return JSON.parse(val); } catch { return val; }
  };
  return {
    ...item,
    addons: tryParse(item.addons),
    variant_selection: tryParse(item.variant_selection),
    modifier_selection: tryParse(item.modifier_selection),
    tax_breakdown: tryParse(item.tax_breakdown),
  };
}

export function getSettingValue(key: string): string | null {
  const row = getDatabase().prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string | null }
    | undefined;
  return row?.value ?? null;
}

export function getAllSettings(): Record<string, string> {
  const rows = getDatabase().prepare('SELECT key, value FROM settings').all() as { key: string; value: string | null }[];
  return Object.fromEntries(rows.map((row) => [row.key, row.value ?? '']));
}

export function upsertSettings(entries: Record<string, string | undefined | null>): void {
  const stmt = getDatabase().prepare(`
    INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  for (const [key, val] of Object.entries(entries)) {
    if (val !== undefined) stmt.run(key, val ?? '', now());
  }
}

/** Settings owned by a service: never readable or writable through the generic settings API or an export. */
export function isInternalSettingKey(key: string): boolean {
  return key === 'jwt_secret' || key === 'schema_version' || key === 'recovery_attempts' || key.startsWith('cloud_') || key.startsWith('connect_');
}

const databaseReplacedListeners = new Set<() => void>();

/** Runs `listener` after a restore swaps the database, so cached state can be dropped. */
export function onDatabaseReplaced(listener: () => void): () => void {
  databaseReplacedListeners.add(listener);
  return () => { databaseReplacedListeners.delete(listener); };
}

export function notifyDatabaseReplaced(): void {
  for (const listener of databaseReplacedListeners) {
    try { listener(); } catch (error) { console.error('[DB] Database-replaced listener failed:', error); }
  }
}

export function tenantBusinessDayStartTime(): string {
  return normalizeBusinessDayStartTime(getSettingValue('business_day_start_time'));
}

/** Timestamps are UTC; the SQLite form carries no zone, so add one before parsing. */
export function parseDbTimestamp(ts: string | null | undefined): Date {
  if (!ts) return new Date(NaN);
  return /^\d{4}-\d{2}-\d{2} /.test(ts) ? new Date(`${ts.replace(' ', 'T')}Z`) : new Date(ts);
}

/** The install identity FloAdmin expects: `pos_` plus 40 hex of the device secret's sha256. */
export function ensureCloudIdentity(): { posHash: string; deviceSecret: string } {
  let deviceSecret = getSettingValue('cloud_device_secret');
  if (!deviceSecret) {
    deviceSecret = randomBytes(32).toString('hex');
    upsertSettings({ cloud_device_secret: deviceSecret });
  }
  const posHash = `pos_${createHash('sha256').update(deviceSecret).digest('hex').slice(0, 40)}`;
  if (getSettingValue('cloud_pos_hash') !== posHash) upsertSettings({ cloud_pos_hash: posHash });
  return { posHash, deviceSecret };
}
