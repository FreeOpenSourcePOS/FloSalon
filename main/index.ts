import { app, BrowserWindow, ipcMain, dialog, Menu, Tray, nativeImage, powerMonitor, session, shell } from 'electron';
import * as path from 'path';
import { initDatabase, closeDatabase } from './db';
import { startServer, stopServer, getLocalIP, getServerPort, isServerRunning } from './server';
import { MDNS_HOST } from './security/local-network';
import { syncMdns, stopMdns } from './services/mdns';
import { isNetworkAccessOn, onNetworkAccessChange } from './services/network-access';
import { initPrinter } from './printers/thermal';
import { registerIpcHandlers } from './ipc';
import { startAutoBackups } from './services/backups';
import { isOfflineMode } from './services/offline-mode';
import { connectConnector } from './services/connect/connector';
import { supportTickets } from './services/support-tickets';
import { registerUsbDevicePermissions } from './usb-device-permissions';
import log from 'electron-log/main';
import { autoUpdater } from 'electron-updater';

const isMasBuild =
  process.env.MAS_BUILD === '1' ||
  (process as NodeJS.Process & { mas?: boolean }).mas === true;
// The Mac App Store and the Microsoft Store install updates themselves.
const isStoreBuild = isMasBuild || process.windowsStore === true;

log.initialize();
log.transports.file.level = 'info';
log.transports.console.level = 'debug';
const logPath = log.transports.file.getFile().path.replace(/[^\/\\]+$/, '');
console.log('[Log] Log files location:', logPath);

let updateAvailable = false;
let updateDownloaded = false;

function setupAutoUpdater(): void {
  autoUpdater.logger = log;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    mainWindow?.webContents.send('update-status', { status: 'checking' });
  });

  autoUpdater.on('update-available', (info) => {
    updateAvailable = true;
    mainWindow?.webContents.send('update-status', { status: 'available', version: info.version, releaseDate: info.releaseDate });
    dialog.showMessageBox({
      type: 'info',
      title: 'Update Available',
      message: `FloSalon ${info.version} is available!`,
      buttons: ['Download', 'Later'],
      defaultId: 0,
    }).then((result) => {
      if (result.response === 0) autoUpdater.downloadUpdate();
    });
  });

  autoUpdater.on('update-not-available', () => {
    mainWindow?.webContents.send('update-status', { status: 'up-to-date' });
  });

  autoUpdater.on('download-progress', (progress) => {
    mainWindow?.webContents.send('update-status', { status: 'downloading', percent: progress.percent });
  });

  autoUpdater.on('update-downloaded', (info) => {
    updateDownloaded = true;
    mainWindow?.webContents.send('update-status', { status: 'ready-to-install', version: info.version });
    dialog.showMessageBox({
      type: 'info',
      title: 'Update Ready',
      message: 'Update downloaded!',
      detail: `Version ${info.version} will install when you quit.`,
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
    }).then((result) => {
      if (result.response === 0) { isQuitting = true; autoUpdater.quitAndInstall(); }
    });
  });

  autoUpdater.on('error', (err) => {
    const is404 = err.message?.includes('404') || err.message?.includes('Cannot find latest');
    if (is404) {
      mainWindow?.webContents.send('update-status', { status: 'up-to-date' });
    } else {
      log.error('[Update] Error:', err);
      mainWindow?.webContents.send('update-status', { status: 'error', error: err.message });
    }
  });
}

function checkForUpdates(): void {
  if (isStoreBuild) { mainWindow?.webContents.send('update-status', { status: 'store' }); return; }
  // Settings promises that Offline mode stops this check too.
  if (isOfflineMode()) { mainWindow?.webContents.send('update-status', { status: 'offline' }); return; }
  if (!isDev) {
    autoUpdater.checkForUpdates().catch((err) => console.error('[Update] Check failed:', err));
  } else {
    mainWindow?.webContents.send('update-status', { status: 'dev-mode' });
  }
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let stopAutoBackups: (() => void) | null = null;

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

const assetPath = (file: string): string =>
  path.join(isDev ? path.join(__dirname, '../../assets') : path.join(process.resourcesPath, 'assets'), file);

/** Window and taskbar icon on Windows and Linux; macOS uses the app bundle's icon. */
const windowIcon = assetPath(process.platform === 'win32' ? 'icon.ico' : 'icons/256x256.png');

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 768,
    title: 'FloSalon',
    icon: windowIcon,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
    show: false,
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    if (isDev) mainWindow?.webContents.openDevTools();
  });

  mainWindow.loadURL(`http://localhost:${getServerPort()}`);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const port = getServerPort();
    const isLocal = url.startsWith(`http://localhost:${port}/`) || url.startsWith(`http://127.0.0.1:${port}/`);
    if (isLocal) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: { width: 1280, height: 800, title: 'FloSalon', icon: windowIcon, webPreferences: { contextIsolation: true, nodeIntegration: false } },
      };
    }
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) { event.preventDefault(); mainWindow?.hide(); }
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.webContents.on('render-process-gone', (event, details) => {
    log.error('[Window] Renderer process gone:', details.reason);
    if (details.reason !== 'clean-exit') {
      dialog.showMessageBox({ type: 'error', title: 'App Crashed', message: 'The app crashed and will restart.', buttons: ['OK'] }).then(() => {
        mainWindow?.destroy(); mainWindow = null; createWindow();
      });
    }
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    log.error('[Window] Failed to load:', errorCode, errorDescription);
  });
}

function createTray(): void {
  // macOS tints the "Template" image for the menu bar; Windows picks a size from the .ico.
  const iconPath = assetPath(
    process.platform === 'darwin' ? 'trayTemplate.png' : process.platform === 'win32' ? 'icon.ico' : 'icons/32x32.png',
  );

  try {
    const icon = nativeImage.createFromPath(iconPath);
    tray = new Tray(icon);

    const contextMenu = Menu.buildFromTemplate([
      { label: 'Open FloSalon', click: () => mainWindow?.show() },
      { type: 'separator' },
      { label: 'Quit', click: () => { isQuitting = true; app.quit(); } },
    ]);

    tray.setToolTip('FloSalon');
    tray.setContextMenu(contextMenu);
    tray.on('double-click', () => mainWindow?.show());
  } catch {
    console.log('[Tray] Icon not found, skipping tray');
  }
}

/** For actions that answer on screen: the window may be hidden in the tray. */
function sendToShownWindow(channel: string): void {
  mainWindow?.show();
  mainWindow?.webContents.send(channel);
}

function createMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    // macOS shows the first menu under the app's name.
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Ticket', accelerator: 'CmdOrCtrl+N', click: () => sendToShownWindow('new-order') },
        { type: 'separator' },
        { label: 'Backup Database', click: () => sendToShownWindow('backup-database') },
        { label: 'Restore Backup', click: () => sendToShownWindow('restore-backup') },
        { type: 'separator' },
        { label: 'Exit', accelerator: 'CmdOrCtrl+Q', click: () => { isQuitting = true; app.quit(); } },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'Tickets',
      submenu: [
        { label: 'View All Tickets', accelerator: 'CmdOrCtrl+O', click: () => sendToShownWindow('view-orders') },
      ],
    },
    {
      label: 'Salon',
      submenu: [
        { label: 'Appointments', click: () => sendToShownWindow('view-appointments') },
        { label: 'Service Board', click: () => sendToShownWindow('view-board') },
      ],
    },
    {
      label: 'Reports',
      submenu: [
        { label: 'Daily Summary', click: () => sendToShownWindow('report-daily') },
      ],
    },
    {
      label: 'Settings',
      submenu: [
        { label: 'Business Settings', click: () => sendToShownWindow('settings-business') },
        { label: 'Tax Settings', click: () => sendToShownWindow('settings-tax') },
        { label: 'Printer Setup', click: () => sendToShownWindow('settings-printer') },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'About FloSalon', click: () => showAbout() },
        ...(isStoreBuild ? [] : [{ label: 'Check for Updates', click: () => {
          // The one asked for by hand says why nothing happens.
          if (isOfflineMode()) void dialog.showMessageBox({ type: 'info', title: 'Check for Updates', message: 'Offline mode is on. Turn it off in Settings, under Business, to check for updates.' });
          else checkForUpdates();
        } }]),
      ],
    },
  ];

  if (isDev) {
    template.push({
      label: 'Developer',
      submenu: [
        { label: 'Toggle DevTools', accelerator: 'F12', click: () => mainWindow?.webContents.toggleDevTools() },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => mainWindow?.webContents.reload() },
      ],
    });
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function showAbout(): void {
  const port = getServerPort();
  const addresses = isNetworkAccessOn()
    ? [`URL: http://${MDNS_HOST}:${port}`, `IP:  http://${getLocalIP()}:${port}`]
    : [`URL: http://localhost:${port}`];
  dialog.showMessageBox({
    type: 'info',
    title: 'About FloSalon',
    message: 'FloSalon Desktop',
    detail: [
      `Version: ${app.getVersion()}`,
      `Electron: ${process.versions.electron}`,
      `Node: ${process.versions.node}`,
      '',
      'A self-hosted, offline-first Salon POS system.',
      '',
      ...addresses,
    ].join('\n'),
  });
}

async function initialize(): Promise<void> {
  try {
    console.log('[FloSalon] Initializing...');

    console.log('[FloSalon] Initializing database...');
    initDatabase();

    console.log('[FloSalon] Starting local server...');
    await startServer();

    // Advertised only while other devices are allowed.
    const advertise = (enabled: boolean) => syncMdns(enabled, getServerPort(), app.getVersion());
    onNetworkAccessChange(advertise);
    advertise(isNetworkAccessOn());

    console.log('[FloSalon] Initializing printer...');
    await initPrinter();

    console.log('[FloSalon] Registering IPC handlers...');
    registerIpcHandlers();

    ipcMain.handle('get-update-status', () => ({ updateAvailable, updateDownloaded, version: app.getVersion() }));
    ipcMain.handle('check-for-updates', () => { checkForUpdates(); });
    ipcMain.handle('get-status', () => {
      const mem = process.memoryUsage();
      return {
        server: isServerRunning() ? 'running' : 'stopped',
        memory: { heapUsed: Math.round(mem.heapUsed / 1024 / 1024), heapTotal: Math.round(mem.heapTotal / 1024 / 1024), rss: Math.round(mem.rss / 1024 / 1024) },
        uptime: process.uptime(),
        port: getServerPort(),
      };
    });

    // Both stay silent until the owner turns FloConnect on or somebody submits a ticket.
    connectConnector.start();
    supportTickets.start();
    stopAutoBackups = startAutoBackups();
    powerMonitor.on('resume', () => connectConnector.resume());

    // The window loads from this origin. Registered once, as the window can be recreated.
    registerUsbDevicePermissions(session.defaultSession, {
      origin: `http://localhost:${getServerPort()}`,
      window: () => mainWindow,
      approvalsFile: path.join(app.getPath('userData'), 'usb-printer-approvals.json'),
    });

    console.log('[FloSalon] Creating window...');
    createWindow();
    createTray();
    createMenu();
    if (!isStoreBuild) {
      setupAutoUpdater();
      setTimeout(() => checkForUpdates(), 5000);
    }

    console.log('[FloSalon] Ready!');
  } catch (error) {
    console.error('[FloSalon] Initialization error:', error);
    dialog.showErrorBox('Initialization Error', `Failed to start FloSalon: ${error}`);
    app.quit();
  }
}

app.whenReady().then(initialize);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (mainWindow === null) createWindow();
  else mainWindow.show();
});

app.on('before-quit', () => { isQuitting = true; });

app.on('quit', () => {
  console.log('[FloSalon] Shutting down...');
  stopMdns();
  connectConnector.stop();
  supportTickets.stop();
  stopAutoBackups?.();
  stopServer();
  closeDatabase();
  console.log('[FloSalon] Goodbye!');
});

process.on('uncaughtException', (error) => { log.error('[FloSalon] Uncaught exception:', error); });
process.on('unhandledRejection', (reason) => { log.error('[FloSalon] Unhandled rejection:', reason); });
