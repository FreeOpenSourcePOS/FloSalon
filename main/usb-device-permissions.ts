/**
 * WebUSB printer access, adapted from FloCafe. Only the app's own window and
 * origin may ask, only USB printers are offered, and the user approves each one.
 */
import { dialog, type BrowserWindow, type Session, type USBDevice } from 'electron';
import * as fs from 'fs';

const PRINTER_CLASS = 7;

type ClassedDevice = {
  deviceClass?: number;
  configurations?: { interfaces?: { alternates?: { interfaceClass?: number }[] }[] }[];
};

export function isUsbPrinter(device: unknown): boolean {
  const { deviceClass, configurations } = device as ClassedDevice;
  return deviceClass === PRINTER_CLASS || !!configurations?.some((configuration) =>
    configuration.interfaces?.some((entry) =>
      entry.alternates?.some((alternate) => alternate.interfaceClass === PRINTER_CLASS)));
}

/**
 * The permission check is not given the device's ID or classes, so approvals go by
 * what it is given. Printers without a serial number are remembered by model.
 */
const approvalKey = (device: { vendorId: number; productId: number; serialNumber?: string }): string =>
  `${device.vendorId}:${device.productId}:${device.serialNumber ?? ''}`;

function loadApprovals(file: string): Set<string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return new Set(Array.isArray(parsed) ? parsed.filter((key) => typeof key === 'string') : []);
  } catch {
    return new Set();
  }
}

function deviceLabel(device: USBDevice): string {
  const hex = (id: number) => id.toString(16).padStart(4, '0');
  const name = device.productName || `USB printer ${hex(device.vendorId)}:${hex(device.productId)}`;
  const details = [device.manufacturerName, device.serialNumber].filter(Boolean).join(', ');
  return details ? `${name} (${details})` : name;
}

export function registerUsbDevicePermissions(session: Session, options: {
  origin: string;
  window: () => BrowserWindow | null;
  approvalsFile: string;
  /** Replaced in tests. */
  ask?: (window: BrowserWindow, box: Electron.MessageBoxOptions) => Promise<{ response: number }>;
}): void {
  const { origin, approvalsFile } = options;
  const ask = options.ask ?? ((window, box) => dialog.showMessageBox(window, box));
  const approved = loadApprovals(approvalsFile);

  const approve = (device: USBDevice): void => {
    approved.add(approvalKey(device));
    try {
      fs.writeFileSync(approvalsFile, JSON.stringify([...approved]), { mode: 0o600 });
    } catch (err) {
      console.warn('[Printer] Failed to save the USB printer approval:', err);
    }
  };

  session.on('select-usb-device', (event, details, callback) => {
    event.preventDefault();
    const window = options.window();
    const main = window?.webContents.mainFrame;
    const frame = details.frame;
    const printers = details.deviceList.filter(isUsbPrinter);
    if (!window || !main || !frame || frame.origin !== origin
      || frame.processId !== main.processId || frame.routingId !== main.routingId || !printers.length) {
      callback();
      return;
    }
    if (printers.length === 1 && approved.has(approvalKey(printers[0]))) {
      callback(printers[0].deviceId);
      return;
    }

    const single = printers.length === 1;
    const buttons = single ? ['Allow'] : printers.map((device, index) => `${index + 1}. ${deviceLabel(device)}`);
    ask(window, {
      type: 'question',
      title: 'Connect USB printer',
      message: single ? 'Allow FloSalon to print to this USB printer?' : 'Choose the USB printer to print to',
      detail: single ? deviceLabel(printers[0]) : undefined,
      buttons: [...buttons, 'Cancel'],
      defaultId: 0,
      cancelId: buttons.length,
      noLink: true,
    })
      .then(({ response }) => {
        const device = response < buttons.length ? printers[response] : undefined;
        if (device) approve(device);
        callback(device?.deviceId);
      })
      .catch(() => callback());
  });

  session.setDevicePermissionHandler((details) =>
    details.deviceType === 'usb' && details.origin === origin && approved.has(approvalKey(details.device as USBDevice)));
}
