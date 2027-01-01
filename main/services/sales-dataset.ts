/**
 * Sales by business day. Money is what `payments` holds, on the day it moved, without tips; refunds are negative
 * rows on the day they were made. Bills, tax, discounts and items count on the day a bill was paid in full
 * (`paid_at`), less what refunds of the period reversed.
 */
import Decimal from 'decimal.js';
import { businessDateForInstant, dayBoundsInTimezone } from '../../shared/business-date';
import type { Payment } from '../../shared/money-types';
import { getDatabase, parseDbTimestamp } from '../db';
import { lineMoney } from './line-money';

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
  };
  /** One row for every day in the range, including days without sales. */
  daily: { business_date: string; paid_bill_count: number; net_collected: number }[];
  items: SalesItemRow[];
};

type CollectedBill = { paid_at: string; tax_amount: number | null; discount_amount: number | null };

const DAY_MS = 86_400_000;

// paid_at is stored both as ISO and as `YYYY-MM-DD HH:MM:SS`. datetime() makes the comparison exact;
// the comparison on the date prefix, which both forms share, lets SQLite use the index.
const PAID_IN_WINDOW = `b.paid_at >= substr(@start, 1, 10) AND b.paid_at < date(@end, '+1 day')
  AND datetime(b.paid_at) >= @start AND datetime(b.paid_at) < @end`;

/** For rows that keep their own business day. */
const dated = (row: string) => `${row}.business_date BETWEEN @from AND @to AND (@until IS NULL OR datetime(${row}.at) < @until)`;
const datedParams = (from: string, to: string, ctx: SalesWindowContext) => ({ from, to, until: ctx.until ?? null });

/** Stored amounts are floats, so each one is brought back to whole minor units before it is added. */
function minorUnits(ctx: SalesWindowContext) {
  const scale = 10 ** ctx.fractionDigits;
  return {
    units: (value: unknown): number => typeof value === 'number' && Number.isFinite(value)
      ? new Decimal(value).mul(scale).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber() : 0,
    money: (units: number): number => new Decimal(units).div(scale).toNumber(),
  };
}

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
  return getDatabase().prepare(`SELECT p.* FROM payments p WHERE ${dated('p')} ORDER BY p.id`)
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
  const byDay = new Map<string, number>();
  const methods = new Map<string, { count: number; total: number }>();
  for (const row of paymentRows(from, to, ctx)) {
    const amount = units(row.amount);
    if (row.kind === 'refund') refunded -= amount;
    else gross += amount;
    byDay.set(row.business_date, (byDay.get(row.business_date) ?? 0) + amount);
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
    return { business_date: date, paid_bill_count: next - first, net_collected: money(byDay.get(date) ?? 0) };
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
      WHERE ${PAID_IN_WINDOW} AND COALESCE(oi.status, '') != 'cancelled'
    `)
    .all(windowOf(from, to, ctx)) as any[];
  for (const row of sold) {
    discount += units(row.discount_amount);
    const entry = itemOf(row);
    entry.quantity += Number(row.quantity) || 0;
    entry.net += units(row.subtotal);
  }
  const netOf = lineNets(units);
  const line = db.prepare('SELECT product_id, product_name, product_sku, subtotal FROM order_items WHERE id = ?');
  for (const back of refundedLines(from, to, ctx)) {
    const row = line.get(back.order_item_id) as any;
    if (!row) continue;
    const entry = itemOf(row);
    entry.quantity -= back.quantity;
    // The same share of the item's sales as of what the client paid; on the running total, so a full refund takes all.
    const net = netOf(back.order_id, back.order_item_id);
    const share = (amount: number) => (net ? Math.round((units(row.subtotal) * amount) / net) : 0);
    entry.net -= share(units(back.earlier) + units(back.amount)) - share(units(back.earlier));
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
  const line = db.prepare(`SELECT i.id, i.quantity, i.performed_by_user_id, o.stylist_id
    FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.id = ?`);
  const shared = db.prepare('SELECT staff_id, share FROM order_item_staff WHERE order_item_id = ? ORDER BY share DESC, staff_id');
  const people = (item: any): { staff_id: string; share: number }[] => {
    const rows = shared.all(item.id) as { staff_id: string; share: number }[];
    // The main person is one of those who share, so rows without them are out of date.
    if (rows.length && (!item.performed_by_user_id || rows.some((row) => row.staff_id === item.performed_by_user_id))) return rows;
    const one = item.performed_by_user_id || item.stylist_id;
    return one ? [{ staff_id: one, share: 100 }] : [];
  };
  /** The last person takes what is left. */
  const split = (amount: number, rows: { share: number }[]) => {
    let left = amount;
    return rows.map((row, index) => {
      const part = index === rows.length - 1 ? left : Math.round((amount * row.share) / 100);
      left -= part;
      return part;
    });
  };

  const work = new Map<string, { quantity: number; amount: number }>();
  const add = (staffId: string, quantity: number, amount: number) => {
    const entry = work.get(staffId) ?? { quantity: 0, amount: 0 };
    work.set(staffId, { quantity: entry.quantity + quantity, amount: entry.amount + amount });
  };
  const netOf = lineNets(units);
  const sold = db.prepare(`SELECT b.order_id, oi.id FROM bills b JOIN order_items oi ON oi.order_id = b.order_id
    WHERE ${PAID_IN_WINDOW} AND COALESCE(oi.status, '') != 'cancelled'`).all(windowOf(from, to, ctx)) as { order_id: number; id: number }[];
  for (const { order_id, id } of sold) {
    const item = line.get(id) as any;
    const rows = people(item);
    split(netOf(order_id, id), rows).forEach((part, index) => add(rows[index].staff_id, item.quantity, part));
  }
  for (const back of refundedLines(from, to, ctx)) {
    const item = line.get(back.order_item_id) as any;
    if (!item) continue;
    const rows = people(item);
    const earlier = split(units(back.earlier), rows);
    split(units(back.earlier) + units(back.amount), rows)
      .forEach((part, index) => add(rows[index].staff_id, -back.quantity, earlier[index] - part));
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

interface TaxPart { title: string; rate: number; amount: number }

/** In minor units and adding up to `tax`, whatever an old bill stored. */
function taxParts(json: string | null, tax: number, units: (value: unknown) => number): TaxPart[] {
  if (!tax) return [];
  let parsed: any[] = [];
  try { const value = JSON.parse(json || '[]'); if (Array.isArray(value)) parsed = value; } catch { /* listed as one part */ }
  const parts = parsed.map((part) => ({ title: String(part.title), rate: Number(part.rate) || 0, amount: units(Number(part.amount)) }));
  const rest = tax - parts.reduce((sum, part) => sum + part.amount, 0);
  if (rest) parts.push({ title: 'Tax', rate: 0, amount: rest });
  return parts;
}

/**
 * Bills and credit notes with their tax, for the accountant. A credit note is negative. One that came too late to
 * lower tax is listed with its tax, which is totalled apart so that the bill's tax stands.
 */
export function salesRegister(from: string, to: string, ctx: SalesWindowContext) {
  const db = getDatabase();
  const { units, money } = minorUnits(ctx);
  const bills = (db.prepare(`SELECT b.bill_number, b.paid_at, b.total, b.tax_amount, b.tax_breakdown, b.round_off,
      c.name AS client_name, c.gstin
    FROM bills b LEFT JOIN customers c ON c.id = b.customer_id WHERE ${PAID_IN_WINDOW}`).all(windowOf(from, to, ctx)) as any[])
    .map((bill) => {
      const at = parseDbTimestamp(bill.paid_at);
      const [total, tax, roundOff] = [units(bill.total), units(bill.tax_amount), units(bill.round_off)];
      return {
        kind: 'bill' as 'bill' | 'credit_note' | 'refund_receipt',
        number: bill.bill_number as string,
        original_number: null as string | null,
        date: businessDateForInstant({ instant: at, timezone: ctx.timezone, startTime: ctx.businessDayStart }),
        at: at.getTime(),
        client_name: bill.client_name as string | null,
        gstin: bill.gstin as string | null,
        taxable: total - tax - roundOff, tax, round_off: roundOff, total,
        parts: taxParts(bill.tax_breakdown, tax, units),
        tax_reduced: true,
      };
    });
  const notes = (db.prepare(`SELECT r.* FROM refunds r WHERE ${dated('r')}`).all(datedParams(from, to, ctx)) as any[])
    .map((refund) => {
      const document = JSON.parse(refund.document);
      const tax = units(refund.tax_amount);
      return {
        kind: document.title as 'bill' | 'credit_note' | 'refund_receipt',
        number: refund.number as string,
        original_number: (document.original?.number ?? null) as string | null,
        date: refund.business_date as string,
        at: parseDbTimestamp(refund.at).getTime(),
        client_name: (document.client?.name ?? null) as string | null,
        gstin: (document.client?.gstin ?? null) as string | null,
        taxable: -units(refund.subtotal), tax: -tax, round_off: -units(refund.round_off), total: -units(refund.total),
        parts: taxParts(refund.tax_breakdown, tax, units).map((part) => ({ ...part, amount: -part.amount })),
        tax_reduced: refund.tax_adjustable !== 0,
      };
    });
  const rows = [...bills, ...notes].sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at);

  const breakdown = new Map<string, TaxPart>();
  for (const part of rows.filter((row) => row.tax_reduced).flatMap((row) => row.parts)) {
    const key = `${part.title}|${part.rate}`;
    breakdown.set(key, { ...part, amount: part.amount + (breakdown.get(key)?.amount ?? 0) });
  }
  const sum = (key: 'taxable' | 'tax' | 'round_off' | 'total', of = rows) => of.reduce((total, row) => total + row[key], 0);
  const inMoney = (parts: TaxPart[]) => parts.map((part) => ({ ...part, amount: money(part.amount) }));
  return {
    rows: rows.map(({ at: _at, parts, ...row }) => ({
      ...row,
      taxable: money(row.taxable), tax: money(row.tax), round_off: money(row.round_off), total: money(row.total),
      tax_breakdown: inMoney(parts),
    })),
    totals: {
      taxable: money(sum('taxable')),
      tax: money(sum('tax', rows.filter((row) => row.tax_reduced))),
      tax_not_reduced: money(sum('tax', rows.filter((row) => !row.tax_reduced))),
      round_off: money(sum('round_off')),
      total: money(sum('total')),
      tax_breakdown: inMoney([...breakdown.values()]),
    },
  };
}
