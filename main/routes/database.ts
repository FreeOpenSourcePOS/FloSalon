import { Router, Request, Response } from 'express';
import Database from 'better-sqlite3';
import {
  addMissingStaff, createBackup, getDatabase, getSettingValue, isInternalSettingKey, removeDemoSignIns, SCHEMA_VERSION,
  tenantBusinessDayStartTime,
} from '../db';
import type { AuditAction } from '../../shared/money-types';
import { insertOldAppointments } from '../services/appointment-lines';
import { audit, auditRow, insertAuditRows } from '../services/audit';
import type { AuthedRequest } from '../services/authorization';
import { backfillMoney } from '../services/money-backfill';
import { STOCK_TABLES, writeOpeningStock } from '../services/schema-v12';
import { createTempFolder, removeTempFolder } from '../lib/temp-folder';
import { markBackupSaved } from '../services/backups';
import * as path from 'path';

const router = Router();

const userOf = (req: Request) => (req as AuthedRequest).user!.userId;
const logData = (req: Request, action: AuditAction) => audit({ userId: userOf(req), action, entity: 'database' });

/** Neither sessions that were ended nor screen pairings travel in a file. */
const NOT_EXPORTED = ['revoked_sessions', 'display_tokens'];
/** Parents before the rows that point at them. Tables not named come first, in the order of the file. */
const IMPORT_ORDER = [
  'staff', 'staff_services', 'resources', 'opening_hours', 'shift_patterns', 'shift_changes', 'time_blocks',
  'appointment_groups', 'appointment_series', 'appointments', 'appointment_services', 'visit_events',
  'cash_days', 'cash_day_reports', 'expense_categories', 'payouts', 'cash_movements', 'refunds', 'refund_lines',
  'payments', 'tip_entries', 'order_item_staff', 'commission_rules', 'commission_entries',
  'prepaid_plans', 'prepaid', 'prepaid_people', 'prepaid_entries', 'waitlist', 'client_messages',
  'suppliers', 'stock_purchases', 'stock_purchase_lines', 'stock_counts', 'stock_count_lines', 'stock_moves',
];
/** The money rows of v9, apart from the log. They point at tickets and bills, which an older file replaces. */
const MONEY_TABLES = [
  'payments', 'refunds', 'refund_lines', 'cash_days', 'cash_day_reports', 'cash_movements', 'order_item_staff',
  'commission_rules', 'commission_entries', 'tip_entries', 'payouts',
];
/** The rows of v10, children first. An older file replaces the clients and bills they belong to. */
const REPEAT_TABLES = [
  'prepaid_entries', 'prepaid_people', 'prepaid', 'prepaid_plans', 'colour_formulas', 'patch_tests', 'client_health',
];

/** The rows of v11, children first. */
const DAILY_TABLES = ['client_messages', 'waitlist'];

/**
 * An export from before v8 knows nothing of staff or visit lines. Its appointments are converted as the
 * migration converts them, and its users become the staff. Call inside the import transaction.
 */
function convertOldImport(db: Database.Database, data: Record<string, any[]>): void {
  if (Array.isArray(data.appointments)) {
    db.exec('DELETE FROM visit_events; DELETE FROM appointment_services; DELETE FROM appointments; DELETE FROM appointment_groups;');
    insertOldAppointments(db, data.appointments, data.appointment_services ?? [],
      getSettingValue('timezone')?.trim() || 'UTC', tenantBusinessDayStartTime());
  }
  // People of the file are made anew; others stay only while an appointment kept from before needs them.
  db.exec(`DELETE FROM staff WHERE id IN (SELECT id FROM users)
    OR id NOT IN (SELECT staff_id FROM appointment_services WHERE staff_id IS NOT NULL)`);
  addMissingStaff();
  removeDemoSignIns();
  for (const table of ['staff_services', 'shift_patterns', 'shift_changes', 'time_blocks']) {
    db.exec(`DELETE FROM ${table} WHERE staff_id IS NOT NULL AND staff_id NOT IN (SELECT id FROM staff)`);
  }
  db.exec('DELETE FROM staff_services WHERE product_id NOT IN (SELECT id FROM products)');
}

router.get('/export', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    
    // Written first, so that the file itself says it was taken.
    logData(req, 'database.export');
    const tables = db.prepare(`
      SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_flo_meta'
    `).all() as { name: string }[];

    const exportData: Record<string, any[]> = {};

    for (const { name: tableName } of tables) {
      if (NOT_EXPORTED.includes(tableName)) continue;
      exportData[tableName] = db.prepare(`SELECT * FROM ${tableName}`).all();
      // The recovery PIN's hash is not exported: six digits are quick to guess from it.
      if (tableName === 'users') for (const row of exportData.users) delete row.recovery_pin_hash;
      if (tableName === 'settings') exportData.settings = exportData.settings.filter((row) => !isInternalSettingKey(row.key));
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `flosaloon-export-${timestamp}.json`;

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.json({
      version: 1,
      app: 'FloSalon',
      exported_at: new Date().toISOString(),
      schema_version: String(SCHEMA_VERSION),
      data: exportData,
    });
  } catch (error: any) {
    console.error('[DB Export] Error:', error);
    res.status(500).json({ error: 'Export failed: ' + error.message });
  }
});

router.post('/import', async (req: Request, res: Response) => {
  try {
    const { data, overwrite } = req.body;

    if (!data || !data.data || typeof data.data !== 'object') {
      return res.status(400).json({ error: 'Invalid import file format' });
    }

    const db = getDatabase();
    const importData = data.data as Record<string, any[]>;
    const importSchemaVersion = parseInt(data.schema_version || '0', 10);

    const requiredTables = ['settings', 'categories', 'products', 'users'];
    const importedTables = Object.keys(importData);
    
    const missingTables = requiredTables.filter(t => !importedTables.includes(t));
    if (missingTables.length > 0) {
      return res.status(400).json({ 
        error: `Missing required tables: ${missingTables.join(', ')}` 
      });
    }

    const { path: backupPath } = await createBackup();
    const hasVersionMismatch = importSchemaVersion !== SCHEMA_VERSION;

    if (hasVersionMismatch) {
      console.log(`[DB Import] Version mismatch: import v${importSchemaVersion} vs current v${SCHEMA_VERSION}. Using data-only merge.`);
    }

    // Read now: the file replaces the users this names.
    const imported = auditRow({ userId: userOf(req), action: 'database.import', entity: 'database' });

    db.exec('BEGIN IMMEDIATE');
    // Tables are replaced one at a time, so links between them are checked at the end.
    db.pragma('defer_foreign_keys = ON');
    
    try {
      // Exports do not carry recovery PINs, so the ones here are kept.
      const pins = db.prepare('SELECT id, recovery_pin_hash AS hash FROM users WHERE recovery_pin_hash IS NOT NULL').all() as { id: string; hash: string }[];
      const legacy = !(importSchemaVersion >= 8);
      const beforeMoney = !(importSchemaVersion >= 9);
      if (beforeMoney) {
        for (const table of MONEY_TABLES) db.exec(`DELETE FROM ${table}`);
        db.exec('DELETE FROM expense_categories WHERE key IS NULL');
        if (Array.isArray(importData.loyalty_ledger)) db.exec('DELETE FROM loyalty_ledger');
      }
      if (!(importSchemaVersion >= 10)) for (const table of REPEAT_TABLES) db.exec(`DELETE FROM ${table}`);
      if (!(importSchemaVersion >= 11)) for (const table of DAILY_TABLES) db.exec(`DELETE FROM ${table}`);
      const beforeStock = !(importSchemaVersion >= 12);
      if (beforeStock) for (const table of STOCK_TABLES) db.exec(`DELETE FROM ${table}`);
      const ordered = [...importedTables].sort((a, b) => IMPORT_ORDER.indexOf(a) - IMPORT_ORDER.indexOf(b));
      for (const tableName of ordered) {
        const rows = importData[tableName];
        // A file must not bring logged-out sessions back.
        if (!rows || !Array.isArray(rows) || NOT_EXPORTED.includes(tableName)) continue;
        if (legacy && (tableName === 'appointments' || tableName === 'appointment_services')) continue;

        if (overwrite && tableName === 'settings') {
          const keys = db.prepare('SELECT key FROM settings').all() as { key: string }[];
          const remove = db.prepare('DELETE FROM settings WHERE key = ?');
          for (const { key } of keys) if (!isInternalSettingKey(key)) remove.run(key);
        }
        // The activity log is only ever added to.
        if (tableName === 'audit_log') {
          insertAuditRows(rows);
          continue;
        }
        const currentCols = getTableColumns(db, tableName);
        if (rows.length === 0) {
          if (overwrite && currentCols.length && tableName !== 'settings') db.exec(`DELETE FROM ${tableName}`);
          continue;
        }
        const importCols = Object.keys(rows[0]);
        // Table and column names come from the file, so accept only ones this database has.
        const commonCols = importCols.filter(c => currentCols.includes(c) && c !== 'recovery_pin_hash');

        if (commonCols.length === 0) continue;

        if (tableName === 'settings') {
          const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
          for (const row of rows) if (!isInternalSettingKey(String(row.key))) upsert.run(row.key, row.value, row.updated_at ?? null);
          continue;
        }

        if (overwrite || hasVersionMismatch) {
          db.exec(`DELETE FROM ${tableName}`);
        }

        const colList = commonCols.join(', ');
        const placeholders = commonCols.map(() => '?').join(', ');
        const insertStmt = db.prepare(
          `INSERT INTO ${tableName} (${colList}) VALUES (${placeholders})`
        );
        
        for (const row of rows) {
          insertStmt.run(...commonCols.map(col => row[col]));
        }
        
        console.log(`[DB Import] ${tableName}: ${rows.length} rows (${commonCols.length} columns)`);
      }
      
      if (legacy) convertOldImport(db, importData);
      else addMissingStaff();
      if (beforeMoney) backfillMoney(db);
      if (beforeStock) writeOpeningStock(db);

      const keepPin = db.prepare('UPDATE users SET recovery_pin_hash = ? WHERE id = ?');
      for (const { id, hash } of pins) keepPin.run(hash, id);

      // Without an owner nobody could manage the store, and without any user first-time setup would open again.
      if (!db.prepare("SELECT id FROM users WHERE role = 'owner' AND is_active = 1").get()) {
        db.exec('ROLLBACK');
        return res.status(400).json({ error: 'The file has no active owner, so nothing was imported' });
      }

      insertAuditRows([imported]);
      db.exec('COMMIT');
      res.json({ 
        success: true, 
        message: hasVersionMismatch 
          ? 'Data imported with schema compatibility (some fields may be missing)'
          : 'Database imported successfully',
        backup: backupPath,
        schemaVersionMismatch: hasVersionMismatch,
        importedSchemaVersion: importSchemaVersion,
        currentSchemaVersion: SCHEMA_VERSION
      });
    } catch (err: any) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (error: any) {
    console.error('[DB Import] Error:', error);
    res.status(500).json({ error: 'Import failed: ' + error.message });
  }
});

function getTableColumns(db: Database.Database, tableName: string): string[] {
  try {
    const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as { name: string }[];
    return columns.map(col => col.name);
  } catch {
    return [];
  }
}

router.get('/backup', async (req: Request, res: Response) => {
  try {
    logData(req, 'database.backup');
    const { path: backupPath, schemaVersion } = await createBackup();
    res.json({ 
      success: true, 
      path: backupPath,
      filename: path.basename(backupPath),
      schemaVersion
    });
  } catch (error: any) {
    console.error('[DB Backup] Error:', error);
    res.status(500).json({ error: 'Backup failed: ' + error.message });
  }
});

/** A copy of the database as a backup file, without the recovery PINs. */
router.get('/download', async (req: Request, res: Response) => {
  let folder: string | undefined;
  const clean = () => { if (folder) void removeTempFolder(folder); };
  try {
    logData(req, 'database.download');
    folder = createTempFolder('download');
    const file = path.join(folder, 'download.db');
    await createBackup(file);
    const copy = new Database(file);
    // VACUUM drops the old values from the file's free space.
    copy.exec('UPDATE users SET recovery_pin_hash = NULL; VACUUM');
    copy.close();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.download(file, `flosaloon-database-${timestamp}.db`, (error) => {
      clean();
      if (!error) markBackupSaved();
    });
  } catch (error: any) {
    clean();
    console.error('[DB Download] Error:', error);
    res.status(500).json({ error: 'Download failed: ' + error.message });
  }
});

router.get('/tables', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const tables = db.prepare(`
      SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_flo_meta'
      ORDER BY name
    `).all() as { name: string }[];

    const tableInfo = tables.map(({ name: tableName }) => {
      const count = db.prepare(`SELECT COUNT(*) as count FROM ${tableName}`).get() as { count: number };
      return { name: tableName, rows: count.count };
    });

    res.json({ tables: tableInfo });
  } catch (error: any) {
    console.error('[DB Tables] Error:', error);
    res.status(500).json({ error: error.message });
  }
});

export const databaseRoutes = router;
