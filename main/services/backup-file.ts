import Database from 'better-sqlite3';
import * as fs from 'fs';
import { SCHEMA_VERSION } from '../db';
import { AUDIT_TRIGGERS } from './schema-v9';

export const NOT_A_BACKUP = 'This file is not a FloSalon backup';

/** Columns every FloSalon backup has, whatever its version. The product ones tell it apart from a FloCafe backup. */
const EXPECTED = {
  settings: ['key', 'value'],
  users: ['id', 'password', 'role', 'is_active'],
  categories: ['id', 'name'],
  products: ['id', 'kind', 'service_duration_minutes'],
  customers: ['id'],
  orders: ['id'],
  order_items: ['id'],
  bills: ['id'],
};

/** Why the file cannot be restored, or null when it can. Changes nothing. */
export function checkBackupFile(file: string): string | null {
  const header = Buffer.alloc(16);
  const handle = fs.openSync(file, 'r');
  try {
    fs.readSync(handle, header, 0, header.length, 0);
  } finally {
    fs.closeSync(handle);
  }
  if (header.toString('latin1') !== 'SQLite format 3\0') return NOT_A_BACKUP;

  let backup: Database.Database | undefined;
  try {
    backup = new Database(file, { readonly: true });
    if (backup.pragma('integrity_check', { simple: true }) !== 'ok') return NOT_A_BACKUP;
    // Either one would run its own SQL inside the salon's database, so only FloSalon's own triggers pass, word for word.
    const code = backup.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('trigger', 'view')").all() as { name: string; sql: string }[];
    if (code.some(({ name, sql }) => !Object.hasOwn(AUDIT_TRIGGERS, name) || sql !== AUDIT_TRIGGERS[name])) return NOT_A_BACKUP;
    for (const [table, columns] of Object.entries(EXPECTED)) {
      const found = (backup.pragma(`table_info(${table})`) as { name: string }[]).map((column) => column.name);
      if (columns.some((column) => !found.includes(column))) return NOT_A_BACKUP;
    }
    const meta = backup.prepare("SELECT value FROM _flo_meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
    const version = Number(meta?.value);
    if (!Number.isInteger(version) || version < 1) return NOT_A_BACKUP;
    if (version > SCHEMA_VERSION) return 'This backup was made by a newer version of FloSalon. Update the app first.';
    if (!backup.prepare("SELECT 1 FROM users WHERE role = 'owner' AND is_active = 1").get()) return 'This backup has no active owner';
    return null;
  } catch {
    return NOT_A_BACKUP;
  } finally {
    backup?.close();
  }
}
