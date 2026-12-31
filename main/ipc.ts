import { ipcMain, app, shell } from 'electron';
import { registerBackupHandlers } from './backup-ipc';

export function registerIpcHandlers(): void {
  registerBackupHandlers();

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
