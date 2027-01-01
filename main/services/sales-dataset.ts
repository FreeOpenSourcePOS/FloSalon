/**
 * Sales by business day. Money is what `payments` holds, on the day it moved, without tips; refunds are negative
 * rows on the day they were made. Bills, tax, discounts and items count on the day a bill was paid in full
 * (`paid_at`), less what refunds of the period reversed.
 *
 * Paying from a voucher or package is not money: it was received when that was sold (repeat-visits.md 7).
 */
import Decimal from 'decimal.js';
import { businessDateForInstant, dayBoundsInTimezone } from '../../shared/business-date';
import type { Payment } from '../../shared/money-types';
import {
  PACKAGE_METHOD, VOUCHER_METHOD, type MoneyFigures, type PrepaidEntry, type PrepaidKind, type PrepaidReport, type TaxTiming,
} from '../../shared/prepaid-types';
import { getDatabase, parseDbTimestamp } from '../db';
import { itemStaff, split } from './commission';
import { lineMoney } from './line-money';
import { heldValue } from './prepaid';

export type SalesWindowContext = {
  timezone: string;
  businessDayStart: string;
  fractionDigits: number;
  /** Leaves out what came later, to compare an earlier day with a day still going on. UTC `YYYY-MM-DD HH:MM:SS`. */
  until?: string;
};

export type SalesItemRow = {
  product_id: string;
  product_name: string;
  product_sku: string | null;
  quantity: number;
  /** After line discounts and before any order discount. */
  net_item_sales: number;
};

export type SalesDataset = {
  summary: {
    paid_bill_count: number;
    gross_collected: number;
    refunds_issued: number;
    net_collected: number;
    tax_total: number;
    discount_total: number;
    payment_methods: { method: string; count: number; total: number }[];
    /** Left out while nothing prepaid exists. */
    advance?: MoneyFigures;
  };
  /** One row for every day in the range, including days without sales. */
  daily: { business_date: string; paid_bill_count: number; gross_collected: number; refunds_issued: number; net_collected: number }[];
  items: SalesItemRow[];
};

type CollectedBill = { paid_at: string; tax_amount: number | null; discount_amount: number | null };

const DAY_MS = 86_400_000;

// paid_at is stored both as ISO and as `YYYY-MM-DD HH:MM:SS`. datetime() makes the comparison exact;
// the comparison on the date prefix, which both forms share, lets SQLite use the index.
const PAID_IN_WINDOW = `b.paid_at >= substr(@start, 1, 10) AND b.paid_at < date(@end, '+1 day')
  AND datetime(b.paid_at) >= @start AND datetime(b.paid_at) < @end`;

export const isPrepaidMethod = (method: string) => method === VOUCHER_METHOD || method === PACKAGE_METHOD;

/** SQL that leaves out what is not money. */
export const moneyOnly = (column: string) => `${column} NOT IN ('${VOUCHER_METHOD}', '${PACKAGE_METHOD}')`;

/** A sale paid in part has a holding but no entry yet. */
export const hasPrepaid = () => !!getDatabase().prepare('SELECT 1 FROM prepaid UNION ALL SELECT 1 FROM prepaid_entries LIMIT 1').get();

/** A line that sells a package, membership or voucher is not work or goods: its value counts when it is used. */
const saleLine = (item: string) => `EXISTS (SELECT 1 FROM products s WHERE s.id = ${item}.product_id AND s.sells IS NOT NULL)`;

/** For rows that keep their own business day. */
const dated = (row: string) => `${row}.business_date BETWEEN @from AND @to AND (@until IS NULL OR datetime(${row}.at) < @until)`;
const datedParams = (from: string, to: string, ctx: SalesWindowContext) => ({ from, to, until: ctx.until ?? null });

/** Stored amounts are floats, so each one is brought back to whole minor units before it is added. */
export function minorUnits(ctx: SalesWindowContext) {
  const scale = 10 ** ctx.fractionDigits;
  return {
    units: (value: unknown): number => typeof value === 'number' && Number.isFinite(value)
      ? new Decimal(value).mul(scale).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber() : 0,
    money: (units: number): number => new Decimal(units).div(scale).toNumber(),
  };
}

/**
 * Value at the moment it counts in the figures: `sold` is money paid in advance, from the payment rows; the rest
 * are ledger entries. What a ticket uses counts when its bill is paid, and not before; a refund, or a line given
 * back after payment, counts when it happens.
 */
export type LedgerEvent = Pick<PrepaidEntry, 'reason' | 'amount' | 'base' | 'order_item_id' | 'at'> & {
  tax_at: TaxTiming;
  date: string;
  /** Set when it goes where the bill's payment or the refund's money went; else it goes by `at`. */
  bill_id: number | null;
  refund_id: number | null;
  /** Of the payment row it comes from. */
  cash_day_id?: Payment['cash_day_id'];
};

/**
 * Bills that sell something prepaid. Each payment row, voucher ones too, pays in advance the sale lines' share of
 * it, worked out on the running total so that the parts add up to their value exactly. A voucher payment on such
 * a bill is used on the row's day as well, so that paying in parts leaves no day short.
 */
function saleBills(ctx: SalesWindowContext): { ids: Set<number>; events: LedgerEvent[] } {
  const db = getDatabase();
  const { units, money } = minorUnits(ctx);
  const rows = db.prepare(`SELECT b.order_id, b.total, p.bill_id, p.method, p.amount, p.at, p.business_date, p.cash_day_id
    FROM payments p JOIN bills b ON b.id = p.bill_id
    WHERE p.kind IN ('payment', 'correction') AND b.order_id IN (SELECT i.order_id FROM order_items i WHERE ${saleLine('i')})
    ORDER BY p.id`).all() as (Payment & { order_id: number; total: number })[];
  const saleItems = db.prepare(`SELECT i.id, p.kind, p.terms FROM order_items i
    LEFT JOIN prepaid p ON p.sale_order_item_id = i.id AND p.replaced_by IS NULL WHERE i.order_id = ? AND ${saleLine('i')}`);
  const bills = new Map<number, { value: number; paid: number }>();
  const events: LedgerEvent[] = [];
  for (const row of rows) {
    let bill = bills.get(row.bill_id);
    if (!bill) {
      const sold = new Map((saleItems.all(row.order_id) as { id: number; kind: PrepaidKind | null; terms: string }[]).map((item) => [item.id, item]));
      const value = lineMoney(row.order_id).reduce((sum, line) => {
        const item = sold.get(line.order_item_id);
        return sum + (item ? (item.kind ? heldValue({ kind: item.kind, terms: item.terms }, units(line.net)) : units(line.net)) : 0);
      }, 0);
      bills.set(row.bill_id, bill = { value, paid: 0 });
    }
    const total = units(row.total);
    const share = (paid: number) => (total ? Math.round((bill.value * paid) / total) : 0);
    const paid = bill.paid + units(row.amount);
    const event = {
      order_item_id: null, tax_at: 'use' as const, date: row.business_date, at: row.at,
      bill_id: row.bill_id, refund_id: null, cash_day_id: row.cash_day_id,
    };
    const advance = money(share(paid) - share(bill.paid));
    events.push({ ...event, reason: 'sold', amount: advance, base: advance });
    if (row.method === VOUCHER_METHOD) events.push({ ...event, reason: 'used', amount: -row.amount, base: -row.amount });
    bill.paid = paid;
  }
  return { ids: new Set(bills.keys()), events };
}

export function ledger(ctx: SalesWindowContext): LedgerEvent[] {
  const sales = saleBills(ctx);
  const rows = getDatabase().prepare(`
    SELECT e.reason, e.amount, e.base, e.order_item_id, e.at, e.business_date, e.refund_id, p.tax_at,
      e.bill_id IS NOT NULL OR e.order_item_id IS NOT NULL AS on_ticket, b.id AS bill_id, b.paid_at
    FROM prepaid_entries e JOIN prepaid p ON p.id = e.prepaid_id
    LEFT JOIN bills b ON b.id = COALESCE(e.bill_id, (SELECT t.id FROM order_items i JOIN bills t ON t.order_id = i.order_id
      WHERE i.id = e.order_item_id ORDER BY t.paid_at IS NULL, t.id DESC LIMIT 1))
    WHERE e.reason IN ('used', 'give_back', 'refund') ORDER BY e.id
  `).all() as (Omit<LedgerEvent, 'date'> & { business_date: string; on_ticket: number; paid_at: string | null })[];
  const entries = rows.flatMap(({ business_date, on_ticket, paid_at, bill_id, refund_id, ...row }) => {
    // A voucher payment on a sale bill is counted from its payment rows.
    if (row.reason !== 'refund' && row.order_item_id === null && refund_id === null && sales.ids.has(bill_id!)) return [];
    const own = { ...row, date: business_date, bill_id: null, refund_id };
    if (refund_id !== null || row.reason === 'refund' || !on_ticket) return [own];
    if (!paid_at) return [];
    const paid = parseDbTimestamp(paid_at);
    // Without a line it is a payment from a voucher, or its correction: both belong to the bill.
    if (row.reason === 'give_back' && row.order_item_id !== null && parseDbTimestamp(row.at) > paid) return [own];
    const date = businessDateForInstant({ instant: paid, timezone: ctx.timezone, startTime: ctx.businessDayStart });
    return [{ ...own, date, at: paid_at, bill_id }];
  });
  return [...sales.events, ...entries];
}

function ledgerBetween(from: string, to: string, ctx: SalesWindowContext): LedgerEvent[] {
  const until = ctx.until ? parseDbTimestamp(ctx.until) : null;
  return ledger(ctx).filter((event) => event.date >= from && event.date <= to && (!until || parseDbTimestamp(event.at) < until));
}

/** `earned = received - paid in advance + used`. `received` is in minor units. */
export function moneyFigures(received: number, events: LedgerEvent[], ctx: SalesWindowContext): MoneyFigures {
  const { units, money } = minorUnits(ctx);
  let advance = 0;
  let used = 0;
  for (const event of events) {
    if (event.reason === 'sold' || event.reason === 'refund') advance += units(event.amount);
    else used -= units(event.amount);
  }
  return { received: money(received), paid_in_advance: money(advance), used: money(used), earned: money(received - advance + used) };
}

/**
 * Value used on lines that were taxed when the holding was sold: the bill shows nothing for it, so top services
 * and staff sales add it. Otherwise the bill's line already carries the value.
 */
const coveredUse = (from: string, to: string, ctx: SalesWindowContext) => ledgerBetween(from, to, ctx).filter(
  (event): event is LedgerEvent & { order_item_id: number } => event.tax_at === 'sale' && event.order_item_id !== null
    && (event.reason === 'used' || event.reason === 'give_back'),
);

/** Bounds for named SQL parameters: `[start, end)` of the business days `from` to `to`, in UTC. */
export function windowOf(from: string, to: string, ctx: SalesWindowContext) {
  const start = dayBoundsInTimezone(from, ctx.timezone, ctx.businessDayStart)[0];
  const end = dayBoundsInTimezone(to, ctx.timezone, ctx.businessDayStart)[1];
  return { start, end: ctx.until && ctx.until < end ? ctx.until : end };
}

/** Bills paid in full in the business days `from` to `to`, oldest first. */
export function collectedBills(from: string, to: string, ctx: SalesWindowContext): CollectedBill[] {
  return getDatabase()
    .prepare(`
      SELECT b.paid_at, b.tax_amount, b.discount_amount
      FROM bills b WHERE ${PAID_IN_WINDOW} ORDER BY datetime(b.paid_at), b.id
    `)
    .all(windowOf(from, to, ctx)) as CollectedBill[];
}

/** Every money row of the period, oldest first. Only `amount` is sales: tips are in a column of their own. */
export function paymentRows(from: string, to: string, ctx: SalesWindowContext): Payment[] {
  return getDatabase().prepare(`SELECT p.* FROM payments p WHERE ${moneyOnly('p.method')} AND ${dated('p')} ORDER BY p.id`)
    .all(datedParams(from, to, ctx)) as Payment[];
}

const methodOf = (row: Payment) => String(row.method || 'unknown').trim() || 'unknown';

/** How many payments a row adds or, for a correction, takes back. */
const countOf = (row: Payment) => (row.kind === 'payment' ? 1 : row.kind === 'correction' ? Math.sign(row.amount) : 0);

/** What refunds of the period took from each line, with what earlier refunds had taken. */
function refundedLines(from: string, to: string, ctx: SalesWindowContext) {
  return getDatabase().prepare(`
    SELECT l.order_item_id, l.quantity, l.amount, r.order_id,
      (SELECT COALESCE(SUM(e.amount), 0) FROM refund_lines e WHERE e.order_item_id = l.order_item_id AND e.id < l.id) AS earlier
    FROM refunds r JOIN refund_lines l ON l.refund_id = r.id WHERE ${dated('r')} ORDER BY l.id
  `).all(datedParams(from, to, ctx)) as { order_item_id: number; order_id: number; quantity: number; amount: number; earlier: number }[];
}

/** What the client paid for a line, in minor units; each order is worked out once. */
function lineNets(units: (value: unknown) => number) {
  const orders = new Map<number, Map<number, number>>();
  return (orderId: number, itemId: number): number => {
    let lines = orders.get(orderId);
    if (!lines) {
      lines = new Map(lineMoney(orderId).map((line) => [line.order_item_id, units(line.net)]));
      orders.set(orderId, lines);
    }
    return lines.get(itemId) ?? 0;
  };
}

function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += DAY_MS) {
    days.push(new Date(ms).toISOString().slice(0, 10));
  }
  return days;
}

export function buildSalesDataset(from: string, to: string, ctx: SalesWindowContext): SalesDataset {
  const db = getDatabase();
  const { units, money } = minorUnits(ctx);

  let gross = 0;
  let refunded = 0;
  const byDay = new Map<string, { gross: number; refunded: number }>();
  const methods = new Map<string, { count: number; total: number }>();
  for (const row of paymentRows(from, to, ctx)) {
    const amount = units(row.amount);
    if (row.kind === 'refund') refunded -= amount;
    else gross += amount;
    const day = byDay.get(row.business_date) ?? { gross: 0, refunded: 0 };
    if (row.kind === 'refund') day.refunded -= amount;
    else day.gross += amount;
    byDay.set(row.business_date, day);
    const entry = methods.get(methodOf(row)) ?? { count: 0, total: 0 };
    methods.set(methodOf(row), { count: entry.count + countOf(row), total: entry.total + amount });
  }

  const bills = collectedBills(from, to, ctx);
  let tax = 0;
  let discount = 0;
  for (const bill of bills) {
    tax += units(bill.tax_amount);
    discount += units(bill.discount_amount);
  }
  // A refund made too late to lower tax (`tax_adjustable = 0`) leaves the original tax in these figures.
  const reversed = db.prepare(`SELECT r.tax_amount FROM refunds r WHERE r.tax_adjustable != 0 AND ${dated('r')}`)
    .all(datedParams(from, to, ctx)) as { tax_amount: number }[];
  for (const refund of reversed) tax -= units(refund.tax_amount);

  let next = 0;
  const daily = eachDay(from, to).map((date) => {
    const dayEnd = parseDbTimestamp(
      dayBoundsInTimezone(date, ctx.timezone, ctx.businessDayStart)[1],
    ).getTime();
    const first = next;
    while (next < bills.length && parseDbTimestamp(bills[next].paid_at).getTime() < dayEnd) next += 1;
    const sums = byDay.get(date) ?? { gross: 0, refunded: 0 };
    return {
      business_date: date, paid_bill_count: next - first, gross_collected: money(sums.gross),
      refunds_issued: money(sums.refunded), net_collected: money(sums.gross - sums.refunded),
    };
  });

  const items = new Map<string, Omit<SalesItemRow, 'net_item_sales'> & { net: number }>();
  const itemOf = (row: { product_id: unknown; product_name: unknown; product_sku: string | null }) => {
    const key = JSON.stringify([row.product_id, row.product_name, row.product_sku]);
    let entry = items.get(key);
    if (!entry) {
      entry = { product_id: String(row.product_id), product_name: String(row.product_name), product_sku: row.product_sku, quantity: 0, net: 0 };
      items.set(key, entry);
    }
    return entry;
  };
  const sold = db
    .prepare(`
      SELECT oi.product_id, oi.product_name, oi.product_sku, oi.quantity, oi.subtotal, oi.discount_amount
      FROM bills b JOIN order_items oi ON oi.order_id = b.order_id
      WHERE ${PAID_IN_WINDOW} AND COALESCE(oi.status, '') != 'cancelled' AND NOT ${saleLine('oi')}
    `)
    .all(windowOf(from, to, ctx)) as any[];
  for (const row of sold) {
    discount += units(row.discount_amount);
    const entry = itemOf(row);
    entry.quantity += Number(row.quantity) || 0;
    entry.net += units(row.subtotal);
  }
  const netOf = lineNets(units);
  const line = db.prepare(`SELECT product_id, product_name, product_sku, subtotal, tax_type, ${saleLine('i')} AS sale_line
    FROM order_items i WHERE id = ?`);
  for (const back of refundedLines(from, to, ctx)) {
    const row = line.get(back.order_item_id) as any;
    if (!row || row.sale_line) continue;
    const entry = itemOf(row);
    entry.quantity -= back.quantity;
    // The same share of the item's sales as of what the client paid; on the running total, so a full refund takes all.
    const net = netOf(back.order_id, back.order_item_id);
    const share = (amount: number) => (net ? Math.round((units(row.subtotal) * amount) / net) : 0);
    entry.net -= share(units(back.earlier) + units(back.amount)) - share(units(back.earlier));
  }
  for (const event of coveredUse(from, to, ctx)) {
    const row = line.get(event.order_item_id) as any;
    // In the same terms as the line's subtotal, with or without tax.
    if (row) itemOf(row).net -= units(row.tax_type === 'inclusive' ? event.amount : event.base);
  }

  return {
    summary: {
      paid_bill_count: bills.length,
      gross_collected: money(gross),
      refunds_issued: money(refunded),
      net_collected: money(gross - refunded),
      tax_total: money(tax),
      discount_total: money(discount),
      payment_methods: [...methods]
        .filter(([, entry]) => entry.count || entry.total)
        .map(([method, { count, total }]) => ({ method, count, total: money(total) }))
        .sort((a, b) => b.total - a.total || a.method.localeCompare(b.method)),
      ...(hasPrepaid() ? { advance: moneyFigures(gross - refunded, ledgerBetween(from, to, ctx), ctx) } : {}),
    },
    daily,
    items: [...items.values()]
      .filter((item) => item.quantity || item.net)
      .map(({ net, ...item }) => ({ ...item, net_item_sales: money(net) })),
  };
}

/**
 * What each person's work came to: what the client paid for their lines, less refunds of the period. A line done
 * by several people is split by their shares, and the parts add up to the line.
 */
export function staffWork(from: string, to: string, ctx: SalesWindowContext) {
  const db = getDatabase();
  const { units, money } = minorUnits(ctx);
  const line = db.prepare(`SELECT i.id, i.quantity, i.performed_by_user_id, o.stylist_id, ${saleLine('i')} AS sale_line
    FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.id = ?`);
  const people = (item: any) => itemStaff(item.id, item.performed_by_user_id || item.stylist_id);
  const weights = (rows: { share: number }[]) => rows.map((row) => row.share);

  const work = new Map<string, { quantity: number; amount: number }>();
  const add = (staffId: string, quantity: number, amount: number) => {
    const entry = work.get(staffId) ?? { quantity: 0, amount: 0 };
    work.set(staffId, { quantity: entry.quantity + quantity, amount: entry.amount + amount });
  };
  const netOf = lineNets(units);
  const sold = db.prepare(`SELECT b.order_id, oi.id FROM bills b JOIN order_items oi ON oi.order_id = b.order_id
    WHERE ${PAID_IN_WINDOW} AND COALESCE(oi.status, '') != 'cancelled' AND NOT ${saleLine('oi')}`)
    .all(windowOf(from, to, ctx)) as { order_id: number; id: number }[];
  for (const { order_id, id } of sold) {
    const item = line.get(id) as any;
    const rows = people(item);
    split(netOf(order_id, id), weights(rows)).forEach((part, index) => add(rows[index].staff_id, item.quantity, part));
  }
  for (const back of refundedLines(from, to, ctx)) {
    const item = line.get(back.order_item_id) as any;
    if (!item || item.sale_line) continue;
    const rows = people(item);
    const earlier = split(units(back.earlier), weights(rows));
    split(units(back.earlier) + units(back.amount), weights(rows))
      .forEach((part, index) => add(rows[index].staff_id, -back.quantity, earlier[index] - part));
  }
  const covered = new Map<number, number>();
  for (const event of coveredUse(from, to, ctx)) {
    covered.set(event.order_item_id, (covered.get(event.order_item_id) ?? 0) - units(event.amount));
  }
  for (const [id, value] of covered) {
    const item = line.get(id) as any;
    if (!item || !value) continue;
    const rows = people(item);
    split(Math.abs(value), weights(rows)).forEach((part, index) => add(rows[index].staff_id, 0, Math.sign(value) * part));
  }
  return new Map([...work].map(([id, { quantity, amount }]) => [id, { quantity, sales: money(amount) }]));
}

/**
 * Money by who collected it, and tickets by who made them. A correction stays with whoever took the payment it
 * corrects. Payments from before the upgrade have no collector: they go to the ticket's creator, marked estimated.
 */
export function staffCollections(from: string, to: string, ctx: SalesWindowContext) {
  const db = getDatabase();
  const { units, money } = minorUnits(ctx);
  const byId = db.prepare('SELECT user_id, client_request_id FROM payments WHERE id = ?');
  const creator = db.prepare('SELECT o.user_id FROM bills b JOIN orders o ON o.id = b.order_id WHERE b.id = ?');
  const collector = (row: Pick<Payment, 'user_id' | 'client_request_id'>): string | null => {
    // How correctPayment marks the rows it writes.
    const corrects = /^(?:correct|instead):(\d+)$/.exec(row.client_request_id ?? '');
    const original = corrects && (byId.get(Number(corrects[1])) as Payment | undefined);
    return original ? collector(original) : row.user_id;
  };

  const people = new Map<string, {
    collected: number; refunded: number; ordersTaken: number; estimated: boolean;
    bills: Map<number, number>; methods: Map<string, number>;
  }>();
  const personOf = (id: string) => {
    let person = people.get(id);
    if (!person) {
      person = { collected: 0, refunded: 0, ordersTaken: 0, estimated: false, bills: new Map(), methods: new Map() };
      people.set(id, person);
    }
    return person;
  };

  const bills = new Map<number, number>();
  for (const row of paymentRows(from, to, ctx)) {
    if (row.kind === 'tip') continue;
    const by = collector(row);
    const person = personOf(by ?? (creator.get(row.bill_id) as { user_id: string | null } | undefined)?.user_id ?? '');
    const amount = units(row.amount);
    if (!by) person.estimated = true;
    if (row.kind === 'refund') person.refunded -= amount;
    else person.collected += amount;
    person.methods.set(methodOf(row), (person.methods.get(methodOf(row)) ?? 0) + amount);
    person.bills.set(row.bill_id, (person.bills.get(row.bill_id) ?? 0) + countOf(row));
    bills.set(row.bill_id, (bills.get(row.bill_id) ?? 0) + countOf(row));
  }
  const taken = db.prepare(`SELECT user_id, COUNT(*) AS count FROM orders
    WHERE user_id IS NOT NULL AND status != 'cancelled' AND datetime(created_at) >= @start AND datetime(created_at) < @end
    GROUP BY user_id`).all(windowOf(from, to, ctx)) as { user_id: string; count: number }[];
  for (const { user_id, count } of taken) personOf(user_id).ordersTaken = count;

  const counted = (map: Map<number, number>) => [...map.values()].filter((count) => count > 0).length;
  const name = db.prepare('SELECT name FROM users WHERE id = ?');
  const rows = [...people].map(([id, person]) => {
    const billCount = counted(person.bills);
    const net = person.collected - person.refunded;
    return {
      staff_id: id || 'unknown',
      name: (name.get(id) as { name: string } | undefined)?.name ?? 'Unknown',
      collected: money(person.collected),
      refunded: money(person.refunded),
      net: money(net),
      bill_count: billCount,
      avg_ticket: billCount ? money(Math.round(net / billCount)) : 0,
      orders_taken: person.ordersTaken,
      estimated: person.estimated,
      payment_breakdown: Object.fromEntries([...person.methods].filter(([, amount]) => amount).map(([method, amount]) => [method, money(amount)])),
    };
  }).sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));
  const sum = (key: 'collected' | 'refunded') => [...people.values()].reduce((total, person) => total + person[key], 0);
  return {
    totals: {
      collected: money(sum('collected')),
      refunded: money(sum('refunded')),
      net: money(sum('collected') - sum('refunded')),
      // A bill that two people collected on counts once here.
      bill_count: counted(bills),
    },
    rows,
  };
}

export interface TaxPart { title: string; rate: number; amount: number }

/** Tax of an old bill that does not say which one it was. */
export const UNNAMED_TAX = { title: 'Tax', rate: 0 };

/** In minor units and adding up to `tax`, whatever an old bill stored. */
function taxParts(json: string | null, tax: number, units: (value: unknown) => number): TaxPart[] {
  if (!tax) return [];
  let parsed: any[] = [];
  try { const value = JSON.parse(json || '[]'); if (Array.isArray(value)) parsed = value; } catch { /* listed as one part */ }
  const parts = parsed.map((part) => ({ title: String(part.title), rate: Number(part.rate) || 0, amount: units(Number(part.amount)) }));
  const rest = tax - parts.reduce((sum, part) => sum + part.amount, 0);
  if (rest) parts.push({ ...UNNAMED_TAX, amount: rest });
  return parts;
}

/** The money per day, and what is still owed to clients now (repeat-visits.md 7). */
export function prepaidReport(from: string, to: string, ctx: SalesWindowContext & { today: string }): PrepaidReport {
  const { units, money } = minorUnits(ctx);
  const received = new Map<string, number>();
  for (const row of paymentRows(from, to, ctx)) received.set(row.business_date, (received.get(row.business_date) ?? 0) + units(row.amount));
  const events = ledgerBetween(from, to, ctx);
  const days = eachDay(from, to).map((date) => ({
    date, ...moneyFigures(received.get(date) ?? 0, events.filter((event) => event.date === date), ctx),
  }));

  const holdings = getDatabase().prepare(`SELECT p.customer_id, c.name, p.ends_on, SUM(e.amount) AS amount
    FROM prepaid p JOIN prepaid_entries e ON e.prepaid_id = p.id LEFT JOIN customers c ON c.id = p.customer_id
    WHERE p.status = 'active' GROUP BY p.id`).all() as { customer_id: string | null; name: string | null; ends_on: string | null; amount: number }[];
  const held = { valid: 0, expired: 0 };
  const clients = new Map<string | null, { customer_id: string | null; name: string | null; valid: number; expired: number }>();
  for (const holding of holdings) {
    const amount = units(holding.amount);
    if (!amount) continue;
    const part = holding.ends_on && holding.ends_on < ctx.today ? 'expired' : 'valid';
    const client = clients.get(holding.customer_id)
      ?? { customer_id: holding.customer_id, name: holding.name, valid: 0, expired: 0 };
    clients.set(holding.customer_id, { ...client, [part]: client[part] + amount });
    held[part] += amount;
  }
  const inMoney = <T extends { valid: number; expired: number }>(row: T) => ({ ...row, valid: money(row.valid), expired: money(row.expired) });
  return {
    from, to, days,
    held: {
      ...inMoney(held),
      clients: [...clients.values()]
        .sort((a, b) => b.valid + b.expired - a.valid - a.expired || (a.name ?? '').localeCompare(b.name ?? ''))
        .map(inMoney),
    },
  };
}

/**
 * The register's rows in order, in minor units. `order_id` is set on a bill and `refund_id` on a credit note, for
 * reading their lines.
 */
export function registerRows(from: string, to: string, ctx: SalesWindowContext) {
  const db = getDatabase();
  const { units } = minorUnits(ctx);
  const vouchers = new Set((db.prepare(`SELECT sale_order_item_id AS id FROM prepaid
    WHERE kind = 'voucher' AND tax_at = 'use' AND sale_order_item_id IS NOT NULL`).all() as { id: number }[]).map((row) => row.id));
  const advanceOn = (lines: { order_item_id: number; amount: number }[]) =>
    lines.reduce((sum, line) => sum + (vouchers.has(line.order_item_id) ? units(line.amount) : 0), 0);
  const refundLines = db.prepare('SELECT order_item_id, amount FROM refund_lines WHERE refund_id = ?');
  const bills = (db.prepare(`SELECT b.order_id, b.bill_number, b.paid_at, b.total, b.tax_amount, b.tax_breakdown, b.round_off,
      c.name AS client_name, c.gstin
    FROM bills b LEFT JOIN customers c ON c.id = b.customer_id WHERE ${PAID_IN_WINDOW}`).all(windowOf(from, to, ctx)) as any[])
    .map((bill) => {
      const at = parseDbTimestamp(bill.paid_at);
      const [total, tax, roundOff] = [units(bill.total), units(bill.tax_amount), units(bill.round_off)];
      const advance = vouchers.size
        ? advanceOn(lineMoney(bill.order_id).map((line) => ({ order_item_id: line.order_item_id, amount: line.net }))) : 0;
      return {
        order_id: bill.order_id as number | null,
        refund_id: null as number | null,
        kind: 'bill' as 'bill' | 'credit_note' | 'refund_receipt',
        number: bill.bill_number as string,
        original_number: null as string | null,
        date: businessDateForInstant({ instant: at, timezone: ctx.timezone, startTime: ctx.businessDayStart }),
        at: at.getTime(),
        client_name: bill.client_name as string | null,
        gstin: bill.gstin as string | null,
        taxable: total - tax - roundOff - advance, advance, tax, round_off: roundOff, total,
        parts: taxParts(bill.tax_breakdown, tax, units),
        tax_reduced: true,
      };
    });
  const notes = (db.prepare(`SELECT r.* FROM refunds r WHERE ${dated('r')}`).all(datedParams(from, to, ctx)) as any[])
    .map((refund) => {
      const document = JSON.parse(refund.document);
      const tax = units(refund.tax_amount);
      const advance = -advanceOn(refundLines.all(refund.id) as { order_item_id: number; amount: number }[]);
      return {
        order_id: null,
        refund_id: refund.id as number,
        kind: document.title as 'bill' | 'credit_note' | 'refund_receipt',
        number: refund.number as string,
        original_number: (document.original?.number ?? null) as string | null,
        date: refund.business_date as string,
        at: parseDbTimestamp(refund.at).getTime(),
        client_name: (document.client?.name ?? null) as string | null,
        gstin: (document.client?.gstin ?? null) as string | null,
        taxable: -units(refund.subtotal) - advance, advance, tax: -tax, round_off: -units(refund.round_off), total: -units(refund.total),
        parts: taxParts(refund.tax_breakdown, tax, units).map((part) => ({ ...part, amount: -part.amount })),
        tax_reduced: refund.tax_adjustable !== 0,
      };
    });
  return [...bills, ...notes].sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at);
}

/**
 * Bills and credit notes with their tax, for the accountant. A credit note is negative. One that came too late to
 * lower tax is listed with its tax, which is totalled apart so that the bill's tax stands. A voucher taxed when
 * used is not a supply: it is outside the taxable value and listed as `advance`.
 */
export function salesRegister(from: string, to: string, ctx: SalesWindowContext) {
  const { money } = minorUnits(ctx);
  const prepaid = hasPrepaid();
  const rows = registerRows(from, to, ctx);

  const breakdown = new Map<string, TaxPart>();
  for (const part of rows.filter((row) => row.tax_reduced).flatMap((row) => row.parts)) {
    const key = `${part.title}|${part.rate}`;
    breakdown.set(key, { ...part, amount: part.amount + (breakdown.get(key)?.amount ?? 0) });
  }
  const sum = (key: 'taxable' | 'advance' | 'tax' | 'round_off' | 'total', of = rows) => of.reduce((total, row) => total + row[key], 0);
  const inMoney = (parts: TaxPart[]) => parts.map((part) => ({ ...part, amount: money(part.amount) }));
  return {
    rows: rows.map(({ at: _at, order_id: _order, refund_id: _refund, parts, advance, ...row }) => ({
      ...row,
      ...(prepaid ? { advance: money(advance) } : {}),
      taxable: money(row.taxable), tax: money(row.tax), round_off: money(row.round_off), total: money(row.total),
      tax_breakdown: inMoney(parts),
    })),
    totals: {
      taxable: money(sum('taxable')),
      ...(prepaid ? { advance: money(sum('advance')) } : {}),
      tax: money(sum('tax', rows.filter((row) => row.tax_reduced))),
      tax_not_reduced: money(sum('tax', rows.filter((row) => !row.tax_reduced))),
      round_off: money(sum('round_off')),
      total: money(sum('total')),
      tax_breakdown: inMoney([...breakdown.values()]),
    },
  };
}
