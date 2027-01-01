import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';
import { createBackup, getBackupDir, getDatabase, getDbPath, getSettingValue, restoreBackup, upsertSettings } from '../db';
import { clearJWTSecretCache } from '../security/jwt-secret';
import { createTempFolder, removeTempFolder } from '../lib/temp-folder';
import { audit } from './audit';
import { checkBackupFile } from './backup-file';

/** Messages the interface translates (frontend/src/hooks/useApiError.ts). */
export const BACKUP_ERRORS = {
  notAllowed: 'Only the owner can back up or restore',
  saveFailed: 'The backup could not be saved',
  sameFile: 'Choose another place: this is the database FloSalon is using',
  copyFailed: 'The current data could not be copied, so nothing was restored',
  restoreFailed: 'The backup could not be restored',
  openFailed: 'The folder could not be opened',
};

export const AUTO_BACKUPS_KEPT = 7;
const DAILY_FILE = /^flosalon-daily-\d{4}-\d{2}-\d{2}\.db$/;
const CHECK_EVERY_MS = 60 * 60 * 1000;

let queue: Promise<unknown> = Promise.resolve();
/** Runs one backup or restore at a time, so that a restore never closes a database being copied. */
function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => undefined);
  return run;
}

let autoError: string | null = null;

export const isAutoBackupEnabled = (): boolean => getSettingValue('backup_auto') !== 'false';
export const markBackupSaved = (): void => upsertSettings({ backup_last_at: new Date().toISOString() });

function withTempFolder<T>(task: (folder: string) => Promise<T>): Promise<T> {
  const folder = createTempFolder('backup');
  return task(folder).finally(() => removeTempFolder(folder));
}

/** Writes a backup as one file that opens anywhere, with no -wal file beside it. */
async function writeBackup(file: string): Promise<void> {
  await createBackup(file);
  const copy = new Database(file);
  copy.pragma('journal_mode = DELETE');
  copy.close();
}

/** Saves a backup file where the user chose. */
export function saveBackup(target: string, userId?: string): Promise<void> {
  return exclusive(() => withTempFolder(async (folder) => {
    const live = getDbPath();
    const same = (file: string) => fs.existsSync(file) && fs.existsSync(target) && fs.statSync(file).ino === fs.statSync(target).ino;
    if ([live, `${live}-wal`, `${live}-shm`].some((file) => path.resolve(target) === path.resolve(file) || same(file))) {
      throw new Error(BACKUP_ERRORS.sameFile);
    }
    // Written first, so that the file itself says it was taken.
    audit({ userId, action: 'database.download', entity: 'database' });
    // Built aside and then copied: the Mac App Store lets the app write only the chosen file.
    const file = path.join(folder, 'backup.db');
    await writeBackup(file);
    fs.copyFileSync(file, target);
    markBackupSaved();
  }));
}

/** A private copy of `source`, so that what is checked is what gets restored. */
function checkedCopy<T>(source: string, then: (copy: string) => Promise<T>): Promise<T | { error: string }> {
  return withTempFolder<T | { error: string }>(async (folder) => {
    const copy = path.join(folder, 'backup.db');
    fs.copyFileSync(source, copy);
    const problem = checkBackupFile(copy);
    return problem ? { error: problem } : then(copy);
  });
}

/** Why `source` cannot be restored, or null. Changes nothing. */
export async function backupProblem(source: string): Promise<string | null> {
  const result = await checkedCopy(source, async () => ({ error: '' }));
  return result.error || null;
}

export type RestoreOutcome = { safetyCopy: string } | { error: string };

/** Replaces everything with the backup, after saving a copy of the current database. Ends every session. */
export function restoreFrom(source: string, userId?: string): Promise<RestoreOutcome> {
  return exclusive(() => checkedCopy<RestoreOutcome>(source, async (copy) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safetyCopy = path.join(getBackupDir(), `flosalon-before-restore-${stamp}.db`);
    try {
      await writeBackup(safetyCopy);
    } catch (error) {
      console.error('[Backup] Could not copy the current database:', error);
      return { error: BACKUP_ERRORS.copyFailed };
    }
    // These describe this computer, not the salon in the backup.
    const kept = { backup_auto: String(isAutoBackupEnabled()), backup_last_at: getSettingValue('backup_last_at') ?? '' };

    const result = restoreBackup(copy, userId);
    if (!result.success) return { error: BACKUP_ERRORS.restoreFailed };

    upsertSettings(kept);
    // A new signing secret signs everyone out, on this computer and on every other device.
    getDatabase().prepare("DELETE FROM settings WHERE key = 'jwt_secret'").run();
    clearJWTSecretCache();
    return { safetyCopy };
  }));
}

const dailyFiles = (): string[] =>
  fs.existsSync(getBackupDir()) ? fs.readdirSync(getBackupDir()).filter((name) => DAILY_FILE.test(name)).sort() : [];

/** Makes today's backup if it is missing and removes all but the newest ones. */
export function runAutoBackup(today: Date = new Date()): Promise<void> {
  return exclusive(async () => {
    try {
      const users = getDatabase().prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
      if (!isAutoBackupEnabled() || users.count === 0) {
        autoError = null;
        return;
      }
      const day = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
      const name = `flosalon-daily-${day}.db`;
      const file = path.join(getBackupDir(), name);
      if (!fs.existsSync(file)) {
        // Named only when complete, so a cut-off copy is never counted as a backup.
        const partial = `${file}.partial`;
        try {
          fs.rmSync(partial, { force: true });
          await writeBackup(partial);
          fs.renameSync(partial, file);
        } finally {
          fs.rmSync(partial, { force: true });
        }
      }
      const older = dailyFiles().filter((other) => other !== name);
      for (const old of older.slice(0, Math.max(0, older.length - (AUTO_BACKUPS_KEPT - 1)))) {
        fs.rmSync(path.join(getBackupDir(), old), { force: true });
      }
      autoError = null;
    } catch (error: any) {
      console.error('[Backup] Automatic backup failed:', error);
      autoError = error.message;
    }
  });
}

export async function setAutoBackup(enabled: boolean): Promise<void> {
  upsertSettings({ backup_auto: String(enabled) });
  await runAutoBackup();
}

export function backupStatus() {
  const newest = dailyFiles().pop();
  return {
    autoEnabled: isAutoBackupEnabled(),
    lastSavedAt: getSettingValue('backup_last_at') || null,
    lastAutoAt: newest ? fs.statSync(path.join(getBackupDir(), newest)).mtime.toISOString() : null,
    autoError,
  };
}

/** Backs up now and then once a day while the app runs. Returns a function that stops it. */
export function startAutoBackups(): () => void {
  void runAutoBackup();
  // Looked at hourly, so that a computer that slept through midnight catches up.
  const timer = setInterval(() => void runAutoBackup(), CHECK_EVERY_MS);
  return () => clearInterval(timer);
}
