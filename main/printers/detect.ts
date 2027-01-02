import { ippDefaultPrinter, ippListPrinters } from './ipp-client';
import { isKnownDriverOnlyPrinter, matchPrinterProfile, type PaperWidth } from './profiles';
import { powershellArgs, runProgram, usesIpp } from './transport';

/** A print queue the operating system knows. `name` is what printing needs. */
export interface PrinterInfo {
  name: string;
  make: string;
  model: string;
  connectionType: 'usb' | 'network';
  status: 'idle' | 'printing' | 'offline';
  isDefault: boolean;
  ipAddress?: string;
  port?: number;
  paperWidth: PaperWidth;
  profile_id: string | null;
  /** Known not to take ESC/POS, so it cannot print receipts. */
  driver_only: boolean;
}

export async function detectConnectedPrinters(): Promise<PrinterInfo[]> {
  try {
    if (usesIpp()) return await detectIppPrinters();
    return process.platform === 'win32' ? await detectWindowsPrinters() : await detectCupsPrinters();
  } catch (error: any) {
    // No print system, or no queue. The message may hold the encoded script, so only stderr is logged.
    console.log('[Printer] Could not list system printers:', String(error.stderr || error.code || '').trim());
    return [];
  }
}

function describe(
  name: string, make: string, model: string, uri = '',
): Pick<PrinterInfo, 'name' | 'make' | 'model' | 'paperWidth' | 'profile_id' | 'driver_only'> {
  const profile = matchPrinterProfile(name, make, model);
  const narrow = profile ? profile.columns['80mm'] === 32 : /58/.test(`${name} ${model}`);
  return {
    name,
    make: make || profile?.make || '',
    model: model || profile?.label || '',
    paperWidth: narrow ? '58mm' : '80mm',
    profile_id: profile?.id ?? null,
    driver_only: isKnownDriverOnlyPrinter(name, make, model, uri.split('?')[0]),
  };
}

async function detectCupsPrinters(): Promise<PrinterInfo[]> {
  const devices = await runProgram('lpstat', ['-v'], { timeout: 5000 });
  const states = await runProgram('lpstat', ['-p', '-d'], { timeout: 5000 }).catch(() => '');
  const defaultName = /^system default destination: (.+)$/m.exec(states)?.[1].trim();
  return [...devices.matchAll(/^device for (.+?): (\S+)/gm)].map(([, name, uri]) => {
    const state = states.split('\n').find((line) => line.startsWith(`printer ${name} `)) ?? '';
    const status = /\bdisabled\b/.test(state) ? 'offline' : /\bnow printing\b/.test(state) ? 'printing' : 'idle';
    return cupsPrinter(name, uri, status, name === defaultName);
  });
}

async function detectIppPrinters(): Promise<PrinterInfo[]> {
  const printers = await ippListPrinters();
  const defaultName = await ippDefaultPrinter().catch(() => null);
  return printers.map(({ name, uri, state }) =>
    cupsPrinter(name, uri, state === 5 ? 'offline' : state === 4 ? 'printing' : 'idle', name === defaultName));
}

function cupsPrinter(name: string, uri: string, status: PrinterInfo['status'], isDefault: boolean): PrinterInfo {
  const network = /^(?:socket|ipps?|https?|lpd):\/\/(?:[^/@]*@)?(\[[^\]]+\]|[^:/?]+)(?::(\d+))?/i.exec(uri);
  const usb = /^usb:\/\/([^/?]+)\/([^?]+)/i.exec(uri);
  return {
    ...describe(name, safeDecode(usb?.[1]), safeDecode(usb?.[2]), uri),
    connectionType: network ? 'network' : 'usb',
    status,
    isDefault,
    ...(network ? { ipAddress: network[1], port: /^socket/i.test(uri) ? Number(network[2]) || 9100 : 9100 } : {}),
  };
}

function safeDecode(value = ''): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
try {
  Get-CimInstance -ClassName Win32_Printer -Property Name,Default,PrinterStatus,WorkOffline,DriverName |
    Select-Object Name,Default,PrinterStatus,WorkOffline,DriverName |
    ConvertTo-Json -Compress
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;

async function detectWindowsPrinters(): Promise<PrinterInfo[]> {
  const output = (await runProgram('powershell', powershellArgs(WINDOWS_SCRIPT), { timeout: 10_000 })).trim();
  if (!output) return [];
  return [JSON.parse(output)].flat().filter((entry) => entry?.Name).map((entry) => ({
    ...describe(entry.Name, '', entry.DriverName ?? ''),
    connectionType: 'usb' as const,
    // 4 = printing, 6 = stopped, 7 = offline. USB queues often report "other" or "unknown" while ready.
    status: entry.WorkOffline === true || [6, 7].includes(entry.PrinterStatus) ? 'offline' as const
      : entry.PrinterStatus === 4 ? 'printing' as const : 'idle' as const,
    isDefault: entry.Default === true,
  }));
}
