import { Router, Request, Response } from 'express';
import Database from 'better-sqlite3';
import { getDatabase, createBackup, isInternalSettingKey, SCHEMA_VERSION } from '../db';
import { markBackupSaved } from '../services/backups';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const router = Router();

router.get('/export', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    
    const tables = db.prepare(`
      SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_flo_meta'
        AND name != 'revoked_sessions'
    `).all() as { name: string }[];

    const exportData: Record<string, any[]> = {};

    for (const { name: tableName } of tables) {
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

    db.exec('BEGIN IMMEDIATE');
    // Tables are replaced one at a time, so links between them are checked at the end.
    db.pragma('defer_foreign_keys = ON');
    
    try {
      // Exports do not carry recovery PINs, so the ones here are kept.
      const pins = db.prepare('SELECT id, recovery_pin_hash AS hash FROM users WHERE recovery_pin_hash IS NOT NULL').all() as { id: string; hash: string }[];
      for (const tableName of importedTables) {
        const rows = importData[tableName];
        // A file must not bring logged-out sessions back.
        if (!rows || !Array.isArray(rows) || tableName === 'revoked_sessions') continue;

        if (overwrite && tableName === 'settings') {
          const keys = db.prepare('SELECT key FROM settings').all() as { key: string }[];
          const remove = db.prepare('DELETE FROM settings WHERE key = ?');
          for (const { key } of keys) if (!isInternalSettingKey(key)) remove.run(key);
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
      
      const keepPin = db.prepare('UPDATE users SET recovery_pin_hash = ? WHERE id = ?');
      for (const { id, hash } of pins) keepPin.run(hash, id);

      // Without an owner nobody could manage the store, and without any user first-time setup would open again.
      if (!db.prepare("SELECT id FROM users WHERE role = 'owner' AND is_active = 1").get()) {
        db.exec('ROLLBACK');
        return res.status(400).json({ error: 'The file has no active owner, so nothing was imported' });
      }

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
  const clean = () => { if (folder) fs.rmSync(folder, { recursive: true, force: true }); };
  try {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flosalon-download-'));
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
