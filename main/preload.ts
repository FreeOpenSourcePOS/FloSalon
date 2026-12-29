const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  backupDatabase: () => ipcRenderer.invoke('backup-database'),
  restoreBackup: () => ipcRenderer.invoke('restore-backup'),

  getAppInfo: () => ipcRenderer.invoke('get-app-info'),
  getStatus: () => ipcRenderer.invoke('get-status'),

  openWhatsAppShare: (url: string) => ipcRenderer.invoke('open-whatsapp-share', url),

  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  onUpdateStatus: (callback: (status: any) => void) => {
    ipcRenderer.on('update-status', (_event: any, status: any) => callback(status));
  },

  onMenuAction: (callback: (channel: string) => void) => {
    const channels = [
      'new-order', 'quick-search', 'backup-database', 'restore-backup',
      'view-orders', 'report-daily', 'report-sales', 'report-x', 'report-z',
      'settings-business', 'settings-tax', 'settings-printer',
    ];
    channels.forEach((channel) => {
      ipcRenderer.on(channel, () => callback(channel));
    });
  },

  platform: process.platform,
});
