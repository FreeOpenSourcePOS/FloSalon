const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // The main process checks the signed-in user's token on each of these.
  backup: {
    status: (token: string) => ipcRenderer.invoke('backup:status', token),
    save: (token: string) => ipcRenderer.invoke('backup:save', token),
    choose: (token: string) => ipcRenderer.invoke('backup:choose', token),
    restore: (token: string) => ipcRenderer.invoke('backup:restore', token),
    setAuto: (token: string, enabled: boolean) => ipcRenderer.invoke('backup:set-auto', token, enabled),
    openFolder: (token: string) => ipcRenderer.invoke('backup:open-folder', token),
    restoreNotice: () => ipcRenderer.invoke('backup:restore-notice'),
  },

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
    const listeners = channels.map((channel) => {
      const listener = () => callback(channel);
      ipcRenderer.on(channel, listener);
      return [channel, listener] as const;
    });
    return () => listeners.forEach(([channel, listener]) => ipcRenderer.removeListener(channel, listener));
  },

  platform: process.platform,
});
