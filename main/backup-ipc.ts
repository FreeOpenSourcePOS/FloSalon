import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import * as path from 'path';
import { getBackupDir } from './db';
import { verifySession } from './middleware/auth';
import { hasPermission } from './services/authorization';
import { BACKUP_ERRORS, backupProblem, backupStatus, restoreFrom, saveBackup, setAutoBackup } from './services/backups';

const FILTERS = [{ name: 'FloSalon Backup', extensions: ['db'] }];

/** The window says who is signed in; whether that user may do this is decided here. */
function allowed(token: unknown): boolean {
  const user = verifySession(`Bearer ${String(token)}`);
  return !!user && hasPermission(user.userId, 'database.manage');
}

/** Refuses other users and turns a thrown error into a reply. */
function handle(channel: string, failure: string, task: (event: IpcMainInvokeEvent, token: unknown, value: unknown) => unknown): void {
  ipcMain.handle(channel, async (event, token: unknown, value: unknown) => {
    try {
      if (!allowed(token)) return { error: BACKUP_ERRORS.notAllowed };
      return await task(event, token, value);
    } catch (error: any) {
      console.error(`[Backup] ${channel} failed:`, error);
      return { error: error.message === BACKUP_ERRORS.sameFile ? error.message : failure };
    }
  });
}

export function registerBackupHandlers(): void {
  // The file the user picked and has not confirmed yet. The window never names a path.
  let chosen: string | null = null;
  let safetyCopy: string | null = null;
  const parent = (event: IpcMainInvokeEvent) => BrowserWindow.fromWebContents(event.sender)!;

  handle('backup:status', BACKUP_ERRORS.saveFailed, () => {
    // Someone has signed in since the last restore, so its notice has been seen.
    safetyCopy = null;
    return backupStatus();
  });

  handle('backup:save', BACKUP_ERRORS.saveFailed, async (event, token) => {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const result = await dialog.showSaveDialog(parent(event), {
      defaultPath: path.join(app.getPath('downloads'), `flosalon-backup-${timestamp}.db`),
      filters: FILTERS,
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    // The dialog can stay open for long enough for the session to end.
    if (!allowed(token)) return { error: BACKUP_ERRORS.notAllowed };
    await saveBackup(result.filePath, verifySession(`Bearer ${String(token)}`)?.userId);
    return { path: result.filePath };
  });

  handle('backup:choose', BACKUP_ERRORS.restoreFailed, async (event) => {
    chosen = null;
    const result = await dialog.showOpenDialog(parent(event), { filters: FILTERS, properties: ['openFile'] });
    if (result.canceled || !result.filePaths.length) return { canceled: true };
    const problem = await backupProblem(result.filePaths[0]);
    if (problem) return { error: problem };
    chosen = result.filePaths[0];
    return { name: path.basename(chosen) };
  });

  handle('backup:restore', BACKUP_ERRORS.restoreFailed, async (_event, token) => {
    const file = chosen;
    chosen = null;
    if (!file) return { error: BACKUP_ERRORS.restoreFailed };
    const outcome = await restoreFrom(file, verifySession(`Bearer ${String(token)}`)?.userId);
    if ('safetyCopy' in outcome) safetyCopy = outcome.safetyCopy;
    return outcome;
  });

  handle('backup:set-auto', BACKUP_ERRORS.saveFailed, async (_event, _token, enabled) => {
    await setAutoBackup(enabled === true);
    return backupStatus();
  });

  handle('backup:open-folder', BACKUP_ERRORS.openFailed, async () => {
    const problem = await shell.openPath(getBackupDir());
    return problem ? { error: BACKUP_ERRORS.openFailed } : {};
  });

  // Read by the sign-in screen after a restore, when nobody is signed in.
  ipcMain.handle('backup:restore-notice', () => safetyCopy);
}
