import { parseDbTimestamp } from '../db';
import { getCountryByCode, getCurrencyFractionDigits, getCurrencySymbol } from '../countries';
import { formatStoreLocalDateTime } from '../../shared/business-date';
import { toPrintable } from '../../shared/print/text';
import type { Line } from './escpos';
import { receiptLabels, textLabels, type ReceiptLabels } from './receipt-labels';

export interface Rendered {
  lines: Line[];
  warnings: string[];
  /** Nothing was replaced or simplified, and every label is in the store's language. */
  exact: boolean;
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
  /** Compose for an image: every character is kept. */
  image?: boolean;
}

function parseList(value: unknown): any[] {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const RIGHT_TO_LEFT = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

/** Keeps a name, number or date in its own reading order inside a line of another direction. */
function isolate(text: string): string {
  if (!text) return text;
  const first = /\p{L}/u.exec(text)?.[0] ?? '';
  return `${RIGHT_TO_LEFT.test(first) ? '\u2067' : '\u2066'}${text}\u2069`;
}

/** Text for an image: only controls and stray direction marks go. Joiners stay, letters are shaped by them. */
const cleanText = (value: unknown): string => String(value ?? '').normalize('NFC')
  .replace(/[\s\p{Zs}]+/gu, ' ')
  .replace(/[\p{Cc}\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/gu, '')
  .trim();

/** Writes labels and values, and collects what could not be printed, so the caller can tell the user. */
function createWriter({ settings, latin, image = false }: Pick<ReceiptInput, 'settings' | 'latin' | 'image'>) {
  const missing = new Map<string, Set<string>>();
  const wanted = receiptLabels(settings.language);
  const labels = image ? wanted : textLabels(settings.language, latin);
  let exact = true;
  return {
    /** `fallback` stands in when no letter or digit survives. */
    print(value: unknown, field: string, fallback = ''): string {
      const clean = cleanText(value);
      if (image) return isolate(clean);
      const { text, unsupported } = toPrintable(value, latin);
      if (text !== clean) exact = false;
      for (const script of unsupported) missing.set(script, (missing.get(script) ?? new Set()).add(field));
      return unsupported.length && fallback && !/[\p{L}\p{N}]/u.test(text) ? fallback : text;
    },
    /** `values` must have gone through `print` or `plain`. */
    label(key: keyof ReceiptLabels, values: Record<string, string> = {}): string {
      const text = image ? labels[key] : toPrintable(labels[key], latin).text;
      if (text !== wanted[key].replaceAll('’', "'")) exact = false; // a straight apostrophe reads the same
      return text.replace(/\{(\w+)\}/g, (_match, name) => values[name] ?? '');
    },
    /** Numbers, dates and codes that every printer has. */
    plain: (text: string): string => (image ? isolate(text) : text),
    result: (lines: Line[]): Rendered => ({
      lines,
      exact,
      warnings: [...missing].map(([script, fields]) =>
        `This printer cannot print ${script === 'symbols' ? 'some symbols' : `${script} text`} (${[...fields].join(', ')}). It was replaced with "?" or a plain label. Amounts are complete.`),
    }),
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
function taxLines(bill: any, items: any[], tolerance: number, unnamed: string): { title: string; amount: number }[] | null {
  const own = parseList(bill.tax_breakdown);
  const merged = new Map<string, { title: string; amount: number }>();
  for (const line of own.length ? own : items.flatMap((item) => parseList(item.tax_breakdown))) {
    const rate = Number(line?.rate);
    const title = [line?.title || line?.label || line?.name || unnamed, rate > 0 ? `${rate}%` : ''].filter(Boolean).join(' ');
    const entry = merged.get(title) ?? { title, amount: 0 };
    entry.amount += Number(line?.amount) || 0;
    merged.set(title, entry);
  }
  const lines = [...merged.values()].filter((line) => line.amount !== 0);
  const sum = lines.reduce((total, line) => total + line.amount, 0);
  return lines.length && Math.abs(sum - bill.tax_amount) <= tolerance ? lines : null;
}

export function renderReceipt({ bill, order, items, staff, settings, latin, image }: ReceiptInput): Rendered {
  const { print, label, plain, result } = createWriter({ settings, latin, image });
  const format = createMoneyFormatter(settings, latin);
  const { currency, digits } = format;
  const number = (amount: unknown) => plain(format.number(amount));
  const money = (amount: unknown) => plain(format.money(amount));
  const smallest = 10 ** -digits;
  const lines: Line[] = [];
  const add = (text: string, right?: string, style: Partial<Line> = {}) => lines.push({ text, right, ...style });
  const rule = (kind: '-' | '=' = '-') => lines.push({ text: '', rule: kind });

  if (settings.bill_show_name !== 'false' && settings.business_name) {
    add(print(settings.business_name, 'business name', 'Receipt'), undefined, { center: true, bold: true, tall: true });
  }
  if (settings.bill_show_address !== 'false') {
    for (const row of (settings.business_address || '').split(/\r?\n/).filter((part) => part.trim())) {
      add(print(row, 'address'), undefined, { center: true });
    }
  }
  if (settings.bill_show_phone !== 'false' && settings.business_phone) {
    add(`${label('phone')}: ${print(settings.business_phone, 'phone')}`, undefined, { center: true });
  }
  if (settings.bill_show_gstn === 'true' && settings.gstin) {
    const own = getCountryByCode(settings.country)?.taxIdLabel;
    add(`${own ? print(own, 'tax ID label') : label('taxId')}: ${print(settings.gstin, 'tax ID')}`, undefined, { center: true });
  }
  rule('=');
  if (order.status === 'cancelled') add(label('cancelled'), undefined, { center: true, bold: true });
  add(`${label('bill')}: ${print(bill.bill_number, 'bill number')}`);
  add(`${label('date')}: ${plain(storeTime(bill.created_at, settings.timezone || 'UTC'))}`);

  const performerOf = (item: any): string => staff[item.performed_by_user_id || order.stylist_id] ?? '';
  const performers = new Set(items.map(performerOf));
  const shared = performers.size === 1 ? [...performers][0] : '';
  if (shared) add(`${label('stylist')}: ${print(shared, 'stylist name')}`);
  rule();
  add(label('item'), currency ? `${label('amount')} (${currency})` : label('amount'), { bold: true });
  rule();

  items.forEach((item, index) => {
    add(print(item.product_name, 'item names', `Item ${index + 1}`), number(item.subtotal));
    const discount = Number(item.discount_amount) || 0;
    if (item.quantity !== 1 || discount > 0) {
      const less = discount > 0 ? `, ${label('less', { amount: number(discount) })}` : '';
      add(`  ${plain(`${item.quantity} x ${format.number(item.unit_price)}`)}${less}`);
    }
    for (const addon of parseList(item.addons)) {
      const price = Number(addon?.price) || 0;
      add(`  + ${print(addon?.name, 'add-on names', 'Add-on')}${price ? ` (${number(price)})` : ''}`);
    }
    const performer = shared ? '' : performerOf(item);
    if (performer) add(`  ${label('stylist')}: ${print(performer, 'stylist name')}`);
    if (item.special_instructions) add(`  ${label('note')}: ${print(item.special_instructions, 'notes')}`);
  });

  rule();
  const tax = Number(bill.tax_amount) || 0;
  const discount = Number(bill.discount_amount) || 0;
  const roundOff = Number(bill.round_off) || 0;
  add(label('subtotal'), number(bill.subtotal));
  if (discount > 0) add(label('discount'), number(-discount));
  if (tax) {
    const beforeTax = bill.subtotal - discount + roundOff;
    // The total tells whether prices already contained the tax.
    const included = Math.abs(bill.total - beforeTax) < Math.abs(bill.total - beforeTax - tax);
    for (const line of taxLines(bill, items, smallest * Math.max(2, items.length), label('tax')) ?? [{ title: '', amount: tax }]) {
      const title = line.title ? print(line.title, 'tax names', 'Tax') : label('tax');
      add(included ? label('taxIncluded', { tax: title }) : title, number(line.amount));
    }
  }
  if (Math.abs(roundOff) >= smallest / 2) add(label('roundOff'), number(roundOff));
  rule('=');
  add(label('total'), money(bill.total), { bold: true, tall: true });
  rule('=');

  for (const payment of parseList(bill.payment_details)) {
    const known = (['cash', 'card', 'wallet'] as const).find((method) => method === payment?.method);
    const method = known ? label(known) : print(payment?.method && capitalize(String(payment.method).trim()), 'payment method', 'Payment');
    if (method) add(method, number(payment.amount));
  }
  const paid = Number(bill.paid_amount) || 0;
  add(label('paid'), money(paid));
  if (paid - bill.total >= smallest / 2) add(label('change'), money(paid - bill.total));
  else add(label('balanceDue'), money(bill.balance), { bold: bill.balance > 0 });
  add('');
  add(label('thanks'), undefined, { center: true });
  return result(lines);
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function renderTestPage(
  printer: { name: string }, settings: Record<string, string>, columns: number, latin: boolean,
): Rendered {
  const { print, result } = createWriter({ settings, latin });
  const { money } = createMoneyFormatter(settings, latin);
  return result([
    { text: 'FloSalon printer test', center: true, bold: true },
    { text: '', rule: '=' },
    { text: `Printer: ${print(printer.name, 'printer name')}` },
    { text: `Time: ${storeTime(new Date().toISOString(), settings.timezone || 'UTC')}` },
    { text: `Columns: ${columns}` },
    { text: '1234567890'.repeat(Math.ceil(columns / 10)).slice(0, columns) },
    { text: 'Sample amount', right: money(1234.5) },
    ...(latin ? [{ text: 'Accents: é ñ ü ç ã ø' }] : []),
    { text: '', rule: '=' },
    { text: 'The number row must fit on one line. If it wraps, choose fewer columns.' },
  ]);
}

/** What the test page adds when receipts will be images: it shows that the printer accepts them. */
export function renderTestSample(
  printer: { name: string }, settings: Record<string, string>, latin: boolean, image?: boolean,
): Rendered {
  const { print, label, plain, result } = createWriter({ settings, latin, image });
  const { money } = createMoneyFormatter(settings, latin);
  return result([
    { text: '', rule: '-' },
    { text: print(printer.name, 'printer name'), center: true },
    { text: label('total'), right: plain(money(1234.5)), bold: true, tall: true },
    { text: label('thanks'), center: true },
  ]);
}
