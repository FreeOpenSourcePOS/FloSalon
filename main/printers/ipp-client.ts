/**
 * The little of IPP (RFC 8011) that the Mac App Store build needs from CUPS: list the queues and print
 * raw bytes. The sandbox allows the CUPS socket, but not `lp` or `lpstat`.
 */
import * as http from 'http';

/** Tests point this at a fake server. Loopback TCP is used when the socket does not exist. */
export const ippEndpoint = { socketPath: '/private/var/run/cupsd', host: '127.0.0.1', port: 631 };

const OP = { printJob: 0x0002, printerAttributes: 0x000b, getDefault: 0x4001, getPrinters: 0x4002 };
const TAG = {
  operation: 0x01, end: 0x03, printer: 0x04,
  integer: 0x21, boolean: 0x22, enum: 0x23, name: 0x42, keyword: 0x44, uri: 0x45, charset: 0x47, language: 0x48, mime: 0x49,
};
const OK_MAX = 0x00ff;
const NOT_FOUND = 0x0406;
const TIMEOUT_MS = 10_000;

type Value = string | number | boolean;
type Group = Record<string, Value[]>;
type Attribute = [tag: number, name: string, ...values: string[]];

export interface IppResponse {
  status: number;
  /** One per printer-attributes group. */
  printers: Group[];
}

export function encodeIppRequest(operation: number, attributes: Attribute[], body: Buffer = Buffer.alloc(0)): Buffer {
  // Version 2.0, the operation, request id 1.
  const parts = [Buffer.from([2, 0, operation >> 8, operation & 0xff, 0, 0, 0, 1, TAG.operation])];
  const sized = (text: string) => {
    const bytes = Buffer.from(text, 'utf8');
    return [Buffer.from([bytes.length >> 8, bytes.length & 0xff]), bytes];
  };
  const all: Attribute[] = [[TAG.charset, 'attributes-charset', 'utf-8'], [TAG.language, 'attributes-natural-language', 'en'], ...attributes];
  for (const [tag, name, ...values] of all) {
    // Further values of one attribute carry an empty name.
    values.forEach((value, index) => parts.push(Buffer.from([tag]), ...sized(index ? '' : name), ...sized(value)));
  }
  return Buffer.concat([...parts, Buffer.from([TAG.end]), body]);
}

export function parseIppResponse(data: Buffer): IppResponse {
  let offset = 0;
  const take = (length: number): Buffer => {
    if (offset + length > data.length) throw new Error('The print system sent a truncated answer');
    return data.subarray(offset, (offset += length));
  };
  const status = take(8).readUInt16BE(2);
  const printers: Group[] = [];
  let group: Group | undefined;
  let name = '';
  for (;;) {
    const tag = take(1)[0];
    if (tag === TAG.end) break;
    if (tag < 0x10) { // A new group of attributes.
      group = tag === TAG.printer ? {} : undefined;
      if (group) printers.push(group);
      continue;
    }
    name = take(take(2).readUInt16BE()).toString('utf8') || name;
    const raw = take(take(2).readUInt16BE());
    if (!group) continue;
    const value = tag === TAG.integer || tag === TAG.enum ? (raw.length === 4 ? raw.readInt32BE() : 0)
      : tag === TAG.boolean ? raw[0] === 1 : raw.toString('utf8');
    (group[name] ??= []).push(value);
  }
  return { status, printers };
}

type Endpoint = { socketPath: string } | { host: string; port: number };

function send(path: string, body: Buffer, endpoint: Endpoint): Promise<IppResponse> {
  return new Promise((resolve, reject) => {
    const request = http.request({
      ...endpoint, path, method: 'POST', timeout: TIMEOUT_MS,
      headers: { Host: 'localhost', 'Content-Type': 'application/ipp', 'Content-Length': body.length, Connection: 'close' },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => {
        try {
          if (response.statusCode !== 200) throw new Error(`The print system answered HTTP ${response.statusCode}`);
          resolve(parseIppResponse(Buffer.concat(chunks)));
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on('timeout', () => request.destroy(new Error('The print system did not answer in time')));
    request.on('error', reject);
    request.end(body);
  });
}

async function call(path: string, operation: number, attributes: Attribute[], body?: Buffer): Promise<IppResponse> {
  const request = encodeIppRequest(operation, [...attributes, [TAG.name, 'requesting-user-name', 'flosalon']], body);
  let endpoint: Endpoint = { socketPath: ippEndpoint.socketPath };
  for (let attempt = 1; ; attempt++) {
    try {
      return await send(path, request, endpoint);
    } catch (error: any) {
      if (error.code === 'ENOENT' && 'socketPath' in endpoint) endpoint = { host: ippEndpoint.host, port: ippEndpoint.port };
      // Refused means nothing was sent; CUPS may still be starting.
      else if (error.code !== 'ECONNREFUSED' || attempt >= 3) throw error;
      else await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
}

function check(response: IppResponse): IppResponse {
  if (response.status > OK_MAX) throw new Error(`The print system refused the request (IPP status 0x${response.status.toString(16)})`);
  return response;
}

const WANTED: Attribute = [TAG.keyword, 'requested-attributes', 'printer-name', 'device-uri', 'printer-state'];

export interface IppPrinter {
  name: string;
  uri: string;
  /** 3 idle, 4 printing, 5 stopped. */
  state: number;
}

export async function ippListPrinters(): Promise<IppPrinter[]> {
  const response = await call('/', OP.getPrinters, [WANTED]);
  if (response.status === NOT_FOUND) return []; // CUPS says this when there are no queues.
  return check(response).printers.filter((group) => group['printer-name']).map((group) => ({
    name: String(group['printer-name'][0]),
    uri: String(group['device-uri']?.[0] ?? ''),
    state: Number(group['printer-state']?.[0] ?? 3),
  }));
}

export async function ippDefaultPrinter(): Promise<string | null> {
  const response = await call('/', OP.getDefault, [WANTED]);
  if (response.status === NOT_FOUND) return null;
  const name = check(response).printers[0]?.['printer-name']?.[0];
  return name === undefined ? null : String(name);
}

const pathOf = (queue: string) => `/printers/${encodeURIComponent(queue)}`;
const printerUri = (queue: string): Attribute => [TAG.uri, 'printer-uri', `ipp://localhost${pathOf(queue)}`];

/** Null when there is no such queue. */
export async function ippPrinterAttributes(queue: string): Promise<{ state?: number; accepting?: boolean } | null> {
  const response = await call(pathOf(queue), OP.printerAttributes, [
    printerUri(queue), [TAG.keyword, 'requested-attributes', 'printer-state', 'printer-is-accepting-jobs'],
  ]);
  if (response.status === NOT_FOUND) return null;
  const group = check(response).printers[0] ?? {};
  return {
    state: group['printer-state']?.[0] as number | undefined,
    accepting: group['printer-is-accepting-jobs']?.[0] as boolean | undefined,
  };
}

/** The same as `lp -o raw`. */
export async function ippPrintRaw(queue: string, data: Buffer): Promise<void> {
  check(await call(pathOf(queue), OP.printJob, [
    printerUri(queue), [TAG.name, 'job-name', 'FloSalon receipt'], [TAG.mime, 'document-format', 'application/vnd.cups-raw'],
  ], data));
}

/** Prints only to a queue that is there and running, so a job does not wait unseen. */
export async function printViaIpp(queue: string, data: Buffer): Promise<void> {
  const printer = await ippPrinterAttributes(queue);
  if (!printer) throw new Error('No printer with this name is set up in System Settings, under Printers & Scanners');
  if (printer.state === 5) throw new Error('The print queue is stopped. Resume it in System Settings, under Printers & Scanners');
  if (printer.accepting === false) throw new Error('The print queue is not accepting jobs');
  await ippPrintRaw(queue, data);
}
