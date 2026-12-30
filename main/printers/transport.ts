import { execFile, type ExecFileOptions } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { decodePrinterStatus, DLE_EOT, isValidStatusByte, openSocket } from './escpos-status';
import { withNetworkPortLock } from './network-port-lock';
import { validateNetworkPrinterTarget } from './network-target';
import { WINSPOOL_SCRIPT } from './windows-raw-print';

export interface DispatchResult {
  ok: boolean;
  detail?: string;
  /** The printer took the data but says it is off-line (no paper, cover open, or an error). */
  printerOffline?: boolean;
}

const isMasBuild =
  process.env.MAS_BUILD === '1' || (process as NodeJS.Process & { mas?: boolean }).mas === true;

export const osPrintersSupported = (): boolean => !isMasBuild;

const CONNECT_TIMEOUT_MS = 5000;
const WRITE_TIMEOUT_MS = 10_000;
/** Printers take data at printing speed, so long images and many copies need longer. */
const SLOWEST_BYTES_PER_MS = 10;
const DRAIN_TIMEOUT_MS = 600;

export async function printViaNetwork(host: string, port: number, data: Buffer): Promise<DispatchResult> {
  const refused = validateNetworkPrinterTarget(host, port);
  if (refused) return { ok: false, detail: refused };
  try {
    return await withNetworkPortLock(host, port, async () => {
      const socket = await openSocket(host.trim(), port, CONNECT_TIMEOUT_MS);
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('The printer stopped accepting data; part of the page may have printed')),
            WRITE_TIMEOUT_MS + data.length / SLOWEST_BYTES_PER_MS);
          const done = (error?: Error | null) => {
            clearTimeout(timer);
            if (error) reject(error);
            else resolve();
          };
          socket.once('error', done);
          socket.once('close', () => done(new Error('The printer closed the connection')));
          socket.write(data, done);
        });
        // Asking for status keeps slow printers reading to the end before the connection closes.
        const answer = await new Promise<Buffer | null>((resolve) => {
          const timer = setTimeout(() => resolve(null), DRAIN_TIMEOUT_MS);
          const done = (chunk: Buffer | null) => { clearTimeout(timer); resolve(chunk); };
          socket.once('data', done);
          socket.once('end', () => done(null));
          socket.once('close', () => done(null));
          socket.write(DLE_EOT[1]);
        });
        const status = answer?.find(isValidStatusByte);
        return { ok: true, printerOffline: status !== undefined && !decodePrinterStatus(status).online };
      } finally {
        if (!socket.destroyed) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 500);
            socket.once('close', () => { clearTimeout(timer); resolve(); });
            socket.end();
          });
          socket.destroy();
        }
      }
    });
  } catch (error: any) {
    return { ok: false, detail: `Could not print to ${host}:${port}: ${error.message}` };
  }
}

/** Runs a program without a shell: each argument reaches it unchanged. */
export function runProgram(
  file: string, args: string[], options: ExecFileOptions = {}, input?: Buffer,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file, args,
      // C locale: the state words of lpstat are matched in English.
      { timeout: 20_000, windowsHide: true, maxBuffer: 10 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' }, ...options, encoding: 'utf8' },
      (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr })) : resolve(String(stdout))),
    );
    child.stdin?.on('error', () => undefined); // The exit status already reports the failure.
    child.stdin?.end(input);
  });
}

export function powershellArgs(script: string): string[] {
  const utf8 = "$ProgressPreference = 'SilentlyContinue'\ntry { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }\n";
  return ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(utf8 + script, 'utf16le').toString('base64')];
}

/** Prints raw bytes to one named print queue of the operating system. */
export async function printViaQueue(queue: string, data: Buffer): Promise<DispatchResult> {
  if (isMasBuild) return { ok: false, detail: 'The App Store build cannot use system printers. Add the printer by network address.' };
  if (!isValidQueueName(queue)) return { ok: false, detail: 'Invalid printer name' };
  try {
    if (process.platform === 'win32') await printViaWinspool(queue, data);
    else await runProgram('lp', ['-d', queue, '-o', 'raw'], {}, data);
    return { ok: true };
  } catch (error: any) {
    // The message of a failed PowerShell run holds the whole encoded script, so only stderr is shown.
    const detail = String(error.stderr || '').trim().slice(0, 300) || 'the print command failed';
    return { ok: false, detail: `Could not print to "${queue}": ${detail}` };
  }
}

/** `lp` would read a leading dash as an option. */
export function isValidQueueName(name: unknown): name is string {
  return typeof name === 'string' && /^[^\x00-\x1f\x7f]{1,220}$/.test(name) && name.trim() !== '' && !name.trimStart().startsWith('-');
}

async function printViaWinspool(queue: string, data: Buffer): Promise<void> {
  const file = path.join(os.tmpdir(), `flosalon-print-${randomUUID()}.bin`);
  fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
  try {
    await runProgram('powershell', powershellArgs(WINSPOOL_SCRIPT), {
      env: { ...process.env, FLO_PRINTER_NAME: queue, FLO_PRINT_FILE: file },
    });
  } finally {
    fs.rmSync(file, { force: true });
  }
}
