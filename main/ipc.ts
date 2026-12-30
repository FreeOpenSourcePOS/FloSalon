import { ipcMain, dialog, app, shell } from 'electron';
import * as path from 'path';
import { createBackup, restoreBackup, SCHEMA_VERSION, getSchemaVersionFromBackup } from './db';

export function registerIpcHandlers(): void {
  ipcMain.handle('backup-database', async () => {
    try {
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const result = await dialog.showSaveDialog({
        defaultPath: path.join(app.getPath('downloads'), `flosaloon-backup-${timestamp}.db`),
        filters: [{ name: 'SQLite Database', extensions: ['db'] }],
      });

      if (result.canceled || !result.filePath) return { success: false, error: 'Cancelled' };

      const { path: backupPath, schemaVersion } = await createBackup(result.filePath);
      return { success: true, path: backupPath, schemaVersion, message: `Backup saved (Schema v${schemaVersion})` };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('restore-backup', async () => {
    try {
      const result = await dialog.showOpenDialog({
        filters: [{ name: 'SQLite Database', extensions: ['db'] }],
        properties: ['openFile'],
      });

      if (result.canceled || !result.filePaths.length) return { success: false, error: 'Cancelled' };

      const backupPath = result.filePaths[0];
      const backupVersion = getSchemaVersionFromBackup(backupPath);

      if (backupVersion === 0) {
        return { success: false, error: 'Invalid backup file: missing schema version metadata.' };
      }

      const versionMismatch = backupVersion !== SCHEMA_VERSION;
      if (versionMismatch) {
        const confirmResult = await dialog.showMessageBox({
          type: 'warning',
          buttons: ['Restore Anyway', 'Cancel'],
          defaultId: 1,
          title: 'Schema Version Mismatch',
          message: `Backup schema v${backupVersion}, current v${SCHEMA_VERSION}`,
          detail: 'Will import data only (common fields). Continue?',
        });
        if (confirmResult.response !== 0) return { success: false, error: 'Cancelled' };
      }

      const restoreResult = restoreBackup(backupPath, !versionMismatch);
      return {
        success: restoreResult.success,
        mode: restoreResult.mode,
        backupVersion,
        currentVersion: SCHEMA_VERSION,
        tablesRestored: restoreResult.tablesRestored,
        message: restoreResult.success ? `Restored ${restoreResult.tablesRestored} tables` : `Restore failed: ${restoreResult.error}`,
        error: restoreResult.error,
      };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle('get-app-info', async () => ({
    version: app.getVersion(),
    name: app.getName(),
    electron: process.versions.electron,
    node: process.versions.node,
    platform: process.platform,
  }));

  /** Opens a wa.me share link in the user's browser or WhatsApp app; any other address is refused. */
  ipcMain.handle('open-whatsapp-share', async (_event, url: unknown) => {
    try {
      const parsed = new URL(String(url));
      if (parsed.origin !== 'https://wa.me') return { success: false, error: 'Not a WhatsApp link' };
      await shell.openExternal(parsed.toString());
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });

  console.log('[IPC] Handlers registered');
}
