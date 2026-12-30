import { parseDbTimestamp } from '../db';
import { getCountryByCode, getCurrencyFractionDigits, getCurrencySymbol } from '../countries';
import { formatStoreLocalDateTime } from '../../shared/business-date';
import { toPrintable } from '../../shared/print/text';
import type { Line } from './escpos';

export interface Rendered {
  lines: Line[];
  warnings: string[];
}

export interface ReceiptInput {
  bill: any;
  order: any;
  /** Order items that were not cancelled. */
  items: any[];
  /** Staff names by user id. */
  staff: Record<string, string>;
  settings: Record<string, string>;
  latin: boolean;
}

function parseList(value: unknown): any[] {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Collects what could not be printed, so the caller can tell the user. */
function createTextFilter(latin: boolean) {
  const missing = new Map<string, Set<string>>();
  return {
    /** `fallback` stands in when no letter or digit survives. */
    print(value: unknown, field: string, fallback = ''): string {
      const { text, unsupported } = toPrintable(value, latin);
      for (const script of unsupported) missing.set(script, (missing.get(script) ?? new Set()).add(field));
      return unsupported.length && fallback && !/[\p{L}\p{N}]/u.test(text) ? fallback : text;
    },
    warnings: () => [...missing].map(([script, fields]) =>
      `This printer cannot print ${script === 'symbols' ? 'some symbols' : `${script} text`} (${[...fields].join(', ')}). It was replaced with "?" or a plain label. Amounts are complete.`),
  };
}

export function createMoneyFormatter(settings: Record<string, string>, latin: boolean) {
  const locale = getCountryByCode(settings.country)?.locale ?? 'en-US';
  const currency = settings.currency || getCountryByCode(settings.country)?.currency || '';
  // Rial is shown in whole units, as in the rest of the app.
  const digits = currency === 'IRR' ? 0 : getCurrencyFractionDigits(currency);
  const format = new Intl.NumberFormat(locale, {
    numberingSystem: 'latn', minimumFractionDigits: digits, maximumFractionDigits: digits,
  });
  const symbol = getCurrencySymbol(currency, locale);
  const label = /^[ -~]+$/.test(symbol) || (latin && toPrintable(symbol, true).text === symbol) ? symbol : currency;
  const number = (amount: unknown): string => {
    const value = Number(amount) || 0;
    const text = toPrintable(format.format(Math.abs(value))).text;
    return value < 0 && /[1-9]/.test(text) ? `-${text}` : text;
  };
  return { currency, digits, number, money: (amount: unknown) => `${label} ${number(amount)}`.trim() };
}

function storeTime(value: string | null | undefined, timezone: string): string {
  const instant = parseDbTimestamp(value);
  if (Number.isNaN(instant.getTime())) return '';
  try {
    return formatStoreLocalDateTime(instant, timezone).slice(0, 16);
  } catch {
    return `${instant.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  }
}

/** Tax lines of the bill, or of its items when the bill holds none. Null when they do not add up. */
function taxLines(bill: any, items: any[], tolerance: number): { title: string; amount: number }[] | null {
  const own = parseList(bill.tax_breakdown);
  const merged = new Map<string, { title: string; amount: number }>();
  for (const line of own.length ? own : items.flatMap((item) => parseList(item.tax_breakdown))) {
    const rate = Number(line?.rate);
    const title = [line?.title || line?.label || line?.name || 'Tax', rate > 0 ? `${rate}%` : ''].filter(Boolean).join(' ');
    const entry = merged.get(title) ?? { title, amount: 0 };
    entry.amount += Number(line?.amount) || 0;
    merged.set(title, entry);
  }
  const lines = [...merged.values()].filter((line) => line.amount !== 0);
  const sum = lines.reduce((total, line) => total + line.amount, 0);
  return lines.length && Math.abs(sum - bill.tax_amount) <= tolerance ? lines : null;
}

export function renderReceipt({ bill, order, items, staff, settings, latin }: ReceiptInput): Rendered {
  const filter = createTextFilter(latin);
  const { currency, digits, number, money } = createMoneyFormatter(settings, latin);
  const smallest = 10 ** -digits;
  const lines: Line[] = [];
  const add = (text: string, right?: string, style: Partial<Line> = {}) => lines.push({ text, right, ...style });
  const rule = (kind: '-' | '=' = '-') => lines.push({ text: '', rule: kind });

  if (settings.bill_show_name !== 'false' && settings.business_name) {
    add(filter.print(settings.business_name, 'business name', 'Receipt'), undefined, { center: true, bold: true, tall: true });
  }
  if (settings.bill_show_address !== 'false') {
    for (const row of (settings.business_address || '').split(/\r?\n/).filter((part) => part.trim())) {
      add(filter.print(row, 'address'), undefined, { center: true });
    }
  }
  if (settings.bill_show_phone !== 'false' && settings.business_phone) {
    add(`Phone: ${filter.print(settings.business_phone, 'phone')}`, undefined, { center: true });
  }
  if (settings.bill_show_gstn === 'true' && settings.gstin) {
    const label = getCountryByCode(settings.country)?.taxIdLabel ?? 'Tax ID';
    add(`${filter.print(label, 'tax ID label')}: ${filter.print(settings.gstin, 'tax ID')}`, undefined, { center: true });
  }
  rule('=');
  if (order.status === 'cancelled') add('CANCELLED', undefined, { center: true, bold: true });
  add(`Bill: ${filter.print(bill.bill_number, 'bill number')}`);
  add(`Date: ${storeTime(bill.created_at, settings.timezone || 'UTC')}`);

  const performerOf = (item: any): string => staff[item.performed_by_user_id || order.stylist_id] ?? '';
  const performers = new Set(items.map(performerOf));
  const shared = performers.size === 1 ? [...performers][0] : '';
  if (shared) add(`Stylist: ${filter.print(shared, 'stylist name')}`);
  rule();
  add('Item', currency ? `Amount (${currency})` : 'Amount', { bold: true });
  rule();

  items.forEach((item, index) => {
    add(filter.print(item.product_name, 'item names', `Item ${index + 1}`), number(item.subtotal));
    const discount = Number(item.discount_amount) || 0;
    if (item.quantity !== 1 || discount > 0) {
      add(`  ${item.quantity} x ${number(item.unit_price)}${discount > 0 ? `, less ${number(discount)}` : ''}`);
    }
    for (const addon of parseList(item.addons)) {
      const price = Number(addon?.price) || 0;
      add(`  + ${filter.print(addon?.name, 'add-on names', 'Add-on')}${price ? ` (${number(price)})` : ''}`);
    }
    const performer = shared ? '' : performerOf(item);
    if (performer) add(`  Stylist: ${filter.print(performer, 'stylist name')}`);
    if (item.special_instructions) add(`  Note: ${filter.print(item.special_instructions, 'notes')}`);
  });

  rule();
  const tax = Number(bill.tax_amount) || 0;
  const discount = Number(bill.discount_amount) || 0;
  const roundOff = Number(bill.round_off) || 0;
  add('Subtotal', number(bill.subtotal));
  if (discount > 0) add('Discount', number(-discount));
  if (tax) {
    const beforeTax = bill.subtotal - discount + roundOff;
    // The total tells whether prices already contained the tax.
    const included = Math.abs(bill.total - beforeTax) < Math.abs(bill.total - beforeTax - tax);
    for (const line of taxLines(bill, items, smallest * Math.max(2, items.length)) ?? [{ title: 'Tax', amount: tax }]) {
      add(`${included ? 'Incl. ' : ''}${filter.print(line.title, 'tax names', 'Tax')}`, number(line.amount));
    }
  }
  if (Math.abs(roundOff) >= smallest / 2) add('Round off', number(roundOff));
  rule('=');
  add('TOTAL', money(bill.total), { bold: true, tall: true });
  rule('=');

  for (const payment of parseList(bill.payment_details)) {
    const method = filter.print(payment?.method, 'payment method', 'Payment');
    if (method) add(method.charAt(0).toUpperCase() + method.slice(1), number(payment.amount));
  }
  const paid = Number(bill.paid_amount) || 0;
  add('Paid', money(paid));
  if (paid - bill.total >= smallest / 2) add('Change', money(paid - bill.total));
  else add('Balance due', money(bill.balance), { bold: bill.balance > 0 });
  add('');
  add('Thank you!', undefined, { center: true });
  return { lines, warnings: filter.warnings() };
}

export function renderTestPage(
  printer: { name: string }, settings: Record<string, string>, columns: number, latin: boolean,
): Rendered {
  const filter = createTextFilter(latin);
  const { money } = createMoneyFormatter(settings, latin);
  const lines: Line[] = [
    { text: 'FloSalon printer test', center: true, bold: true },
    { text: '', rule: '=' },
    { text: `Printer: ${filter.print(printer.name, 'printer name')}` },
    { text: `Time: ${storeTime(new Date().toISOString(), settings.timezone || 'UTC')}` },
    { text: `Columns: ${columns}` },
    { text: '1234567890'.repeat(Math.ceil(columns / 10)).slice(0, columns) },
    { text: 'Sample amount', right: money(1234.5) },
    ...(latin ? [{ text: 'Accents: é ñ ü ç ã ø' }] : []),
    { text: '', rule: '=' },
    { text: 'The number row must fit on one line. If it wraps, choose fewer columns.' },
  ];
  return { lines, warnings: filter.warnings() };
}
