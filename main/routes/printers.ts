import { Router, type NextFunction, type Request, type Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { getDatabase, now, withTxn } from '../db';
import { hasPermission, requireAnyPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { canSeeOrder } from '../services/visibility';
import { detectConnectedPrinters } from '../printers/detect';
import { discoverLanPrinters, type LanPrinter } from '../printers/lan-discovery';
import { validateNetworkPrinterTarget } from '../printers/network-target';
import { findPrinterProfile, PRINTER_PROFILES, resolveColumns, resolvePrinterProfile, type PrinterRow } from '../printers/profiles';
import { buildBillJob, buildDrawerJob, buildTestJob, dispatchJob, getDefaultPrinter, getPrinterStatus, isPrinterChosen, type PrintOutcome } from '../printers/thermal';
import { isValidQueueName } from '../printers/transport';

const router = Router();
const manage = requirePermission('printers.manage');

const handle = (handler: (req: Request, res: Response) => unknown) =>
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      await handler(req, res);
    } catch (error: any) {
      console.error('[Printers]', error);
      if (!res.headersSent) res.status(500).json({ error: error.message });
    }
  };

const findPrinter = (id: unknown): PrinterRow | undefined =>
  getDatabase().prepare('SELECT * FROM printers WHERE id = ?').get(id) as PrinterRow | undefined;

/** `columns` is the user's override (null = automatic); `effective_columns` is what prints. */
const shape = (printer: PrinterRow) => ({ ...printer, effective_columns: resolveColumns(printer) });

/** Runs the handler with the printer named in the path, or answers 404. */
const withPrinter = (handler: (printer: PrinterRow, req: Request, res: Response) => unknown) =>
  handle((req, res) => {
    const printer = findPrinter(req.params.id);
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    return handler(printer, req, res);
  });

type PrinterFields = Omit<PrinterRow, 'id' | 'is_default'>;

/** Merges a request over the stored row (or the defaults) and validates the result. */
function readFields(body: any, existing?: PrinterRow): PrinterFields | string {
  const pick = <T>(key: string, fallback: T): any => (body[key] === undefined ? fallback : body[key]);
  const optional = (value: unknown) => (value === null || value === '' ? null : value);

  const name = pick('name', existing?.name);
  if (typeof name !== 'string' || !name.trim()) return 'name is required';
  if (!/^[^\x00-\x1f\x7f]{1,128}$/.test(name)) return 'name must be 1-128 characters without control characters';

  const connection_type = pick('connection_type', existing?.connection_type);
  if (!['network', 'usb', 'webusb'].includes(connection_type)) return 'connection_type must be network | usb | webusb';

  const paper_width = pick('paper_width', existing?.paper_width) || '80mm';
  if (!['58mm', '80mm'].includes(paper_width)) return 'paper_width must be 58mm or 80mm';

  const profile_id = optional(pick('profile_id', existing?.profile_id ?? null)) as string | null;
  if (profile_id !== null && !findPrinterProfile(profile_id)) return 'profile_id is not a known printer profile';

  const columnsValue = optional(pick('columns', existing?.columns ?? null));
  const columns = columnsValue === null ? null : Number(columnsValue);
  if (columns !== null && !(Number.isInteger(columns) && columns >= 24 && columns <= 64)) return 'columns must be between 24 and 64';

  const copies = Number(pick('copies', existing?.copies ?? 1));
  if (!(Number.isInteger(copies) && copies >= 1 && copies <= 5)) return 'copies must be between 1 and 5';

  const cut_mode = pick('cut_mode', existing?.cut_mode ?? resolvePrinterProfile({ profile_id, paper_width }).cut);
  if (!['partial', 'full', 'none'].includes(cut_mode)) return 'cut_mode must be partial | full | none';

  const port = Number(optional(pick('port', existing?.port)) ?? 9100);
  if (!(Number.isInteger(port) && port >= 1 && port <= 65535)) return 'port must be between 1 and 65535';

  let ip_address: string | null = null;
  if (connection_type === 'network') {
    ip_address = pick('ip_address', existing?.ip_address);
    const refused = validateNetworkPrinterTarget(ip_address, port);
    if (refused) return refused;
    ip_address = ip_address!.trim();
  }

  const usb_device_path = optional(pick('usb_device_path', existing?.usb_device_path ?? null)) as string | null;
  if (usb_device_path !== null && typeof usb_device_path !== 'string') return 'usb_device_path must be text';
  if (connection_type === 'usb' && !isValidQueueName(usb_device_path ?? name)) return 'The system printer name is not valid';

  return {
    name: name.trim(), connection_type, ip_address, port, usb_device_path, paper_width, profile_id, columns, copies, cut_mode,
    cash_drawer_enabled: pick('cash_drawer_enabled', existing?.cash_drawer_enabled) ? 1 : 0,
  };
}

function makeDefault(id: string): void {
  const db = getDatabase();
  db.prepare('UPDATE printers SET is_default = 0 WHERE id != ?').run(id);
  db.prepare('UPDATE printers SET is_default = 1, updated_at = ? WHERE id = ?').run(now(), id);
}

const orderOfBill = (billId: unknown) =>
  (getDatabase().prepare('SELECT order_id FROM bills WHERE id = ?').get(billId) as { order_id: number } | undefined)?.order_id;

/** While there are printers, one of them is the default. */
function ensureDefault(exceptId = ''): void {
  if (getDefaultPrinter()) return;
  const next = getDatabase()
    .prepare('SELECT id FROM printers ORDER BY id = ?, datetime(created_at), name LIMIT 1')
    .get(exceptId) as { id: string } | undefined;
  if (next) makeDefault(next.id);
}

export function respond(res: Response, printer: PrinterRow, outcome: PrintOutcome): void {
  if (!outcome.ok) {
    res.status(502).json({ error: outcome.error });
    return;
  }
  res.json({
    success: true,
    ...(outcome.bytes ? { webusb: true, printerName: printer.name, bytes: outcome.bytes } : {}),
    ...(outcome.warnings.length ? { warnings: outcome.warnings } : {}),
  });
}

const userOf = (req: Request) => (req as AuthedRequest).user!.userId;

/** Where a printer is connected goes only to those who set printers up. */
function visibleTo(req: Request, printer: PrinterRow) {
  if (hasPermission(userOf(req), 'printers.manage')) return shape(printer);
  const { ip_address: _ip, port: _port, usb_device_path: _path, ...rest } = shape(printer);
  return rest;
}

router.get('/', requireAnyPermission('printers.manage', 'printers.print'), handle((req, res) => {
  const printers = getDatabase().prepare('SELECT * FROM printers ORDER BY is_default DESC, name').all() as PrinterRow[];
  res.json({ printers: printers.map((printer) => visibleTo(req, printer)) });
}));

router.get('/profiles', manage, handle((_req, res) => {
  res.json({ profiles: PRINTER_PROFILES.map(({ latin: _latin, raster: _raster, ...profile }) => profile) });
}));

router.get('/detect', manage, handle(async (_req, res) => {
  res.json({ printers: await detectConnectedPrinters() });
}));

let discovery: Promise<LanPrinter[]> | null = null;
router.get('/discover', manage, handle(async (_req, res) => {
  // One scan at a time: a second request waits for the same result.
  discovery ??= discoverLanPrinters().finally(() => { discovery = null; });
  const found = await discovery;
  res.json({ printers: found.map(({ address, port, name }) => ({ ip_address: address, port, name })) });
}));

router.post('/print-bill', requirePermission('printers.print'), handle(async (req, res) => {
  const { billId, orderId, printer_id } = req.body ?? {};
  if (!billId && !orderId) return res.status(400).json({ error: 'billId or orderId is required' });
  if (!canSeeOrder(userOf(req), billId ? orderOfBill(billId) : orderId)) return res.status(404).json({ error: 'Bill not found' });
  const printer = printer_id ? findPrinter(printer_id) : getDefaultPrinter();
  if (!printer) {
    return printer_id
      ? res.status(404).json({ error: 'Printer not found' })
      : res.status(400).json({ error: 'No default printer configured. Add a printer in Settings.' });
  }
  if (!(await isPrinterChosen(printer))) {
    return res.status(400).json({ error: `Choose the installed printer for "${printer.name}" in Settings, under Printers.` });
  }
  const job = await buildBillJob(printer, { billId, orderId });
  if (!job) return res.status(404).json({ error: 'Bill not found' });
  const outcome = await dispatchJob(printer, job);
  // The browser prints WebUSB jobs itself and reports them through /print-bill/:billId/printed.
  if (outcome.ok && !outcome.bytes) {
    getDatabase().prepare('UPDATE bills SET printed_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), job.billId);
  }
  return respond(res, printer, outcome);
}));

router.post('/print-bill/:billId/printed', requirePermission('printers.print'), handle((req, res) => {
  if (!canSeeOrder(userOf(req), orderOfBill(req.params.billId))) return res.status(404).json({ error: 'Bill not found' });
  const { changes } = getDatabase().prepare('UPDATE bills SET printed_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), req.params.billId);
  return changes ? res.json({ success: true }) : res.status(404).json({ error: 'Bill not found' });
}));

router.get('/:id', requireAnyPermission('printers.manage', 'printers.print'), withPrinter((printer, req, res) => {
  res.json({ printer: visibleTo(req, printer) });
}));

router.get('/:id/status', manage, withPrinter(async (printer, _req, res) => {
  res.json(await getPrinterStatus(printer));
}));

router.post('/', manage, handle((req, res) => {
  const fields = readFields(req.body ?? {});
  if (typeof fields === 'string') return res.status(400).json({ error: fields });
  const id = uuidv4();
  withTxn(() => {
    getDatabase().prepare(`
      INSERT INTO printers (id, name, connection_type, ip_address, port, usb_device_path, paper_width, profile_id, columns,
        copies, cut_mode, cash_drawer_enabled, is_default, created_at, updated_at)
      VALUES (@id, @name, @connection_type, @ip_address, @port, @usb_device_path, @paper_width, @profile_id, @columns,
        @copies, @cut_mode, @cash_drawer_enabled, 0, @now, @now)
    `).run({ ...fields, id, now: now() });
    if (req.body.is_default) makeDefault(id);
    ensureDefault();
  });
  return res.status(201).json({ printer: shape(findPrinter(id)!) });
}));

router.put('/:id', manage, withPrinter((existing, req, res) => {
  const fields = readFields(req.body ?? {}, existing);
  if (typeof fields === 'string') return res.status(400).json({ error: fields });
  withTxn(() => {
    const db = getDatabase();
    db.prepare(`
      UPDATE printers SET name = @name, connection_type = @connection_type, ip_address = @ip_address, port = @port,
        usb_device_path = @usb_device_path, paper_width = @paper_width, profile_id = @profile_id, columns = @columns,
        copies = @copies, cut_mode = @cut_mode, cash_drawer_enabled = @cash_drawer_enabled, updated_at = @now
      WHERE id = @id
    `).run({ ...fields, id: existing.id, now: now() });
    if (req.body.is_default) makeDefault(existing.id);
    else if (req.body.is_default !== undefined) db.prepare('UPDATE printers SET is_default = 0 WHERE id = ?').run(existing.id);
    ensureDefault(existing.id);
  });
  return res.json({ printer: shape(findPrinter(existing.id)!) });
}));

router.delete('/:id', manage, withPrinter((printer, _req, res) => {
  withTxn(() => {
    getDatabase().prepare('DELETE FROM printers WHERE id = ?').run(printer.id);
    ensureDefault();
  });
  res.json({ message: 'Printer deleted' });
}));

router.post('/:id/set-default', manage, withPrinter((printer, _req, res) => {
  withTxn(() => makeDefault(printer.id));
  res.json({ message: 'Default printer set' });
}));

router.post('/:id/test', manage, withPrinter(async (printer, _req, res) => {
  respond(res, printer, await dispatchJob(printer, await buildTestJob(printer)));
}));

router.post('/:id/open-drawer', manage, withPrinter(async (printer, _req, res) => {
  if (!printer.cash_drawer_enabled) return res.status(409).json({ error: 'The cash drawer is turned off for this printer' });
  return respond(res, printer, await dispatchJob(printer, buildDrawerJob()));
}));

export const printerRoutes = router;
