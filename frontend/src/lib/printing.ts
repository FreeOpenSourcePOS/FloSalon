import api from '@/lib/api';

/** The part of WebUSB used here; TypeScript's DOM library does not include it. */
interface UsbDevice {
  productName?: string;
  opened: boolean;
  configuration: {
    interfaces: {
      interfaceNumber: number;
      alternate: { interfaceClass: number; endpoints: { type: string; direction: string; endpointNumber: number }[] };
    }[];
  } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(value: number): Promise<void>;
  releaseInterface(value: number): Promise<void>;
  transferOut(endpoint: number, data: Uint8Array<ArrayBuffer>): Promise<{ status: string }>;
}

interface Usb {
  getDevices(): Promise<UsbDevice[]>;
  requestDevice(options: { filters: { classCode: number }[] }): Promise<UsbDevice>;
}

const PRINTER_CLASS = 7;
const CHUNK_BYTES = 4096;

const browserUsb = () => (navigator as Navigator & { usb?: Usb }).usb;

export const webUsbAvailable = (): boolean => typeof navigator !== 'undefined' && !!browserUsb();

async function pickDevice(usb: Usb, printerName: string): Promise<UsbDevice> {
  const allowed = await usb.getDevices();
  const named = allowed.filter((device) => device.productName?.trim().toLowerCase() === printerName.trim().toLowerCase());
  if (named.length === 1) return named[0];
  if (allowed.length === 1) return allowed[0];
  return usb.requestDevice({ filters: [{ classCode: PRINTER_CLASS }] });
}

async function printOverWebUsb(printerName: string, bytes: number[]): Promise<void> {
  const usb = browserUsb();
  if (!usb) throw new Error('WebUSB is not available in this browser');
  const device = await pickDevice(usb, printerName);
  await device.open();
  try {
    if (!device.configuration) await device.selectConfiguration(1);
    const target = device.configuration?.interfaces.find((entry) => entry.alternate.interfaceClass === PRINTER_CLASS);
    const endpoint = target?.alternate.endpoints.find((entry) => entry.type === 'bulk' && entry.direction === 'out');
    if (!target || !endpoint) throw new Error('This USB device is not a printer');
    await device.claimInterface(target.interfaceNumber);
    const data = new Uint8Array(bytes);
    for (let start = 0; start < data.length; start += CHUNK_BYTES) {
      const { status } = await device.transferOut(endpoint.endpointNumber, data.slice(start, start + CHUNK_BYTES));
      if (status !== 'ok') throw new Error('The printer stopped accepting data');
    }
    await device.releaseInterface(target.interfaceNumber);
  } finally {
    await device.close().catch(() => {});
  }
}

/** Sends a print request and, for a WebUSB printer, the bytes it returns. Gives back the printer's warnings. */
export async function sendPrintJob(path: string, body?: unknown): Promise<{ warnings: string[]; viaBrowser: boolean }> {
  const { data } = await api.post(path, body);
  if (data.webusb) await printOverWebUsb(data.printerName || '', data.bytes);
  return { warnings: data.warnings ?? [], viaBrowser: data.webusb === true };
}

export async function printBill(billId: number): Promise<string[]> {
  const { warnings, viaBrowser } = await sendPrintJob('/printers/print-bill', { billId });
  if (viaBrowser) await api.post(`/printers/print-bill/${billId}/printed`).catch(() => {});
  return warnings;
}
