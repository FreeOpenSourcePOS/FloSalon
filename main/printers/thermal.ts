import { getAllSettings, getDatabase } from '../db';
import { PEOPLE } from '../services/staff';
import { detectConnectedPrinters } from './detect';
import { buildEscPos, DRAWER_KICK, type PrintOptions } from './escpos';
import { probeNetworkPrinterStatus } from './escpos-status';
import { prepaidOnBill } from './prepaid-lines';
import { resolveColumns, resolvePrintArea, resolvePrinterProfile, resolveRasterWidth, type CutMode, type PrinterRow } from './profiles';
import { encodeRaster } from './raster';
import { drawLines } from './raster-renderer';
import { renderReceipt, renderTestPage, renderTestSample, type Rendered } from './receipt';
import { receiptLabels } from './receipt-labels';
import { printViaNetwork, printViaQueue } from './transport';

export interface PrintJob {
  data: Buffer;
  warnings: string[];
}

export type PrintOutcome =
  | { ok: true; warnings: string[]; bytes?: number[] }
  | { ok: false; error: string };

export interface PrinterStatusReport {
  status: 'online' | 'offline' | 'unknown' | 'paper_out' | 'cover_open';
  detail?: string;
}

export function getDefaultPrinter(): PrinterRow | undefined {
  return getDatabase().prepare('SELECT * FROM printers WHERE is_default = 1').get() as PrinterRow | undefined;
}

export async function initPrinter(): Promise<void> {
  const printer = getDefaultPrinter();
  console.log(printer ? `[Printer] Default printer: ${printer.name} (${printer.connection_type})` : '[Printer] No default printer configured');
}

export function optionsFor(printer: PrinterRow): PrintOptions {
  return {
    columns: resolveColumns(printer),
    latin: resolvePrinterProfile(printer).latin,
    cut: printer.cut_mode as CutMode,
    areaWidth: resolvePrintArea(printer),
  };
}

const queueOf = (printer: PrinterRow): string => printer.usb_device_path || printer.name;

function paidInCash(bill: any): boolean {
  try {
    const payments = JSON.parse(bill.payment_details);
    return Array.isArray(payments) && payments.some((payment) =>
      String(payment?.method).toLowerCase() === 'cash' && Number(payment.amount) > 0);
  } catch {
    return false;
  }
}

const RIGHT_TO_LEFT_LANGUAGES = ['ar', 'fa', 'ur'];

/**
 * Raster commands for a page that text cannot print properly, or null when text is good enough.
 * English pages stay text while their letters are Latin; pages in other languages must print exactly.
 * Never rejects: when drawing fails the text page prints, and `failed` holds the warning for it.
 */
export async function drawIfNeeded(
  printer: PrinterRow, settings: Record<string, string>, compose: (image: boolean) => Rendered,
): Promise<{ image?: Buffer; failed?: string }> {
  const text = compose(false);
  const language = settings.language || 'en';
  if (!resolvePrinterProfile(printer).raster || !(text.warnings.length || (language !== 'en' && !text.exact))) return {};
  try {
    const drawn = await drawLines({
      lines: compose(true).lines, width: resolveRasterWidth(printer), language, rtl: RIGHT_TO_LEFT_LANGUAGES.includes(language),
    });
    return { image: encodeRaster(drawn) };
  } catch (error) {
    console.error('[Printer] Could not draw the page, printing plain text:', error);
    return { failed: receiptLabels(language).plainWarning };
  }
}

/** Null when the bill does not exist. */
export async function buildBillJob(
  printer: PrinterRow, by: { billId?: unknown; orderId?: unknown },
): Promise<(PrintJob & { billId: number }) | null> {
  const db = getDatabase();
  const bill = (by.billId
    ? db.prepare('SELECT * FROM bills WHERE id = ?').get(by.billId)
    : db.prepare('SELECT * FROM bills WHERE order_id = ? ORDER BY id DESC').get(by.orderId)) as any;
  const order = bill && (db.prepare('SELECT * FROM orders WHERE id = ?').get(bill.order_id) as any);
  if (!order) return null;
  const items = db.prepare("SELECT * FROM order_items WHERE order_id = ? AND status IS NOT 'cancelled' ORDER BY id").all(order.id) as any[];
  const staff = Object.fromEntries((db.prepare(`SELECT id, name FROM ${PEOPLE} people`).all() as any[]).map((user) => [user.id, user.name]));

  const customer = bill.customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(bill.customer_id) : null;

  const options = optionsFor(printer);
  const settings = getAllSettings();
  const prepaid = prepaidOnBill(bill.id, order.id, items);
  const compose = (image: boolean) => renderReceipt({ bill, order, items, customer, staff, settings, latin: options.latin, image, prepaid });
  const { image, failed } = await drawIfNeeded(printer, settings, compose);
  const { lines, warnings } = compose(false);
  return {
    billId: bill.id,
    warnings: image ? [] : warnings.length || !failed ? warnings : [failed],
    data: buildEscPos(image ? [] : lines, {
      ...options,
      copies: printer.copies,
      // First print only: a reprint must not open the drawer.
      openDrawer: Boolean(printer.cash_drawer_enabled) && !bill.printed_at && paidInCash(bill),
    }, image),
  };
}

export async function buildTestJob(printer: PrinterRow): Promise<PrintJob> {
  const options = optionsFor(printer);
  const settings = getAllSettings();
  const { lines, warnings } = renderTestPage(printer, settings, options.columns, options.latin);
  const { image, failed } = await drawIfNeeded(printer, settings, (asImage) => renderTestSample(printer, settings, options.latin, asImage));
  return { data: buildEscPos(lines, options, image), warnings: image ? [] : warnings.length || !failed ? warnings : [failed] };
}

export const buildDrawerJob = (): PrintJob => ({ data: DRAWER_KICK, warnings: [] });

/** Sends a job to the printer. A WebUSB printer belongs to the browser, so it gets the bytes back. */
export async function dispatchJob(printer: PrinterRow, job: PrintJob): Promise<PrintOutcome> {
  if (printer.connection_type === 'webusb') return { ok: true, warnings: job.warnings, bytes: Array.from(job.data) };
  const result = printer.connection_type === 'network'
    ? await printViaNetwork(printer.ip_address ?? '', printer.port || 9100, job.data)
    : await printViaQueue(queueOf(printer), job.data);
  if (!result.ok) {
    console.error('[Printer]', result.detail);
    return { ok: false, error: result.detail ?? 'Print failed' };
  }
  const offline = 'The printer reports that it is off-line. Check paper and cover; it may print when it is ready again.';
  return { ok: true, warnings: result.printerOffline ? [...job.warnings, offline] : job.warnings };
}

/** False for a system printer, such as the one a new salon starts with, that names no installed queue. */
export async function isPrinterChosen(printer: PrinterRow): Promise<boolean> {
  if (printer.connection_type !== 'usb' || printer.usb_device_path) return true;
  return (await detectConnectedPrinters()).some((candidate) => candidate.name === printer.name);
}

export async function getPrinterStatus(printer: PrinterRow): Promise<PrinterStatusReport> {
  if (printer.connection_type === 'webusb') return { status: 'unknown', detail: 'The browser controls this printer' };
  if (printer.connection_type === 'usb') {
    const queue = (await detectConnectedPrinters()).find((candidate) => candidate.name === queueOf(printer));
    if (!queue) return { status: 'offline', detail: `No system printer is named "${queueOf(printer)}"` };
    if (queue.status === 'offline') return { status: 'offline', detail: 'The system print queue is stopped or offline' };
    // A queue stays ready with the printer unplugged, so this is not proof that it is online.
    return { status: 'unknown', detail: 'The system print queue is ready' };
  }
  const probe = await probeNetworkPrinterStatus(printer.ip_address ?? '', printer.port || 9100);
  if (!probe.reachable) return { status: 'offline', detail: 'No connection to the printer' };
  if (!probe.answered) return { status: 'unknown', detail: 'Connected, but the printer does not report its status' };
  if (probe.paperOut) return { status: 'paper_out' };
  if (probe.coverOpen) return { status: 'cover_open' };
  if (probe.error) return { status: 'offline', detail: probe.error === 'cutter' ? 'Cutter error' : 'Printer error' };
  if (probe.online === false) return { status: 'offline', detail: 'The printer reports that it is off-line' };
  return { status: 'online', ...(probe.paperNearEnd ? { detail: 'Paper is running low' } : {}) };
}
