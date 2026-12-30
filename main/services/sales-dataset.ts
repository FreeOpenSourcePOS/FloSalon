/**
 * Sales by business day, over bills, order_items and payment_details. A bill counts on the day it
 * was paid in full (`paid_at`), with everything collected on it; a partly paid bill counts nowhere yet.
 */
import Decimal from 'decimal.js';
import { dayBoundsInTimezone } from '../../shared/business-date';
import { getDatabase, parseDbTimestamp } from '../db';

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

type CollectedBill = {
  paid_at: string;
  paid_amount: number | null;
  tax_amount: number | null;
  discount_amount: number | null;
  payment_details: string | null;
};

const DAY_MS = 86_400_000;

// paid_at is stored both as ISO and as `YYYY-MM-DD HH:MM:SS`. datetime() makes the comparison exact;
// the comparison on the date prefix, which both forms share, lets SQLite use the index.
const PAID_IN_WINDOW = `b.paid_at >= substr(@start, 1, 10) AND b.paid_at < date(@end, '+1 day')
  AND datetime(b.paid_at) >= @start AND datetime(b.paid_at) < @end`;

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
      SELECT b.paid_at, b.paid_amount, b.tax_amount, b.discount_amount, b.payment_details
      FROM bills b WHERE ${PAID_IN_WINDOW} ORDER BY datetime(b.paid_at), b.id
    `)
    .all(windowOf(from, to, ctx)) as CollectedBill[];
}

function paymentLines(raw: string | null): Record<string, unknown>[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    return (Array.isArray(parsed) ? parsed : [parsed]).filter(
      (line) => line && typeof line === 'object' && !Array.isArray(line),
    );
  } catch {
    return [];
  }
}

function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += DAY_MS) {
    days.push(new Date(ms).toISOString().slice(0, 10));
  }
  return days;
}

export function buildSalesDataset(from: string, to: string, ctx: SalesWindowContext): SalesDataset {
  // Stored amounts are floats, so each one is brought back to whole minor units before it is added.
  const money = (value: unknown): Decimal =>
    new Decimal(typeof value === 'number' && Number.isFinite(value) ? value : 0).toDecimalPlaces(
      ctx.fractionDigits,
      Decimal.ROUND_HALF_UP,
    );

  const bills = collectedBills(from, to, ctx);
  let collected = new Decimal(0);
  let tax = new Decimal(0);
  let discount = new Decimal(0);
  const methods = new Map<string, { count: number; total: Decimal }>();

  let next = 0;
  const daily = eachDay(from, to).map((date) => {
    const dayEnd = parseDbTimestamp(
      dayBoundsInTimezone(date, ctx.timezone, ctx.businessDayStart)[1],
    ).getTime();
    let dayTotal = new Decimal(0);
    const first = next;
    for (; next < bills.length; next += 1) {
      const bill = bills[next];
      if (parseDbTimestamp(bill.paid_at).getTime() >= dayEnd) break;
      dayTotal = dayTotal.plus(money(bill.paid_amount));
      tax = tax.plus(money(bill.tax_amount));
      discount = discount.plus(money(bill.discount_amount));
      for (const line of paymentLines(bill.payment_details)) {
        const method = String(line.method || 'unknown').trim() || 'unknown';
        const entry = methods.get(method) ?? { count: 0, total: new Decimal(0) };
        methods.set(method, { count: entry.count + 1, total: entry.total.plus(money(line.amount)) });
      }
    }
    collected = collected.plus(dayTotal);
    return {
      business_date: date,
      paid_bill_count: next - first,
      net_collected: dayTotal.toNumber(),
    };
  });

  const itemRows = getDatabase()
    .prepare(`
      SELECT oi.product_id, oi.product_name, oi.product_sku, oi.quantity, oi.subtotal, oi.discount_amount
      FROM bills b JOIN order_items oi ON oi.order_id = b.order_id
      WHERE ${PAID_IN_WINDOW} AND COALESCE(oi.status, '') != 'cancelled'
    `)
    .all(windowOf(from, to, ctx)) as {
    product_id: string;
    product_name: string;
    product_sku: string | null;
    quantity: number | null;
    subtotal: number | null;
    discount_amount: number | null;
  }[];
  const items = new Map<string, { row: SalesItemRow; quantity: Decimal; net: Decimal }>();
  for (const row of itemRows) {
    discount = discount.plus(money(row.discount_amount));
    const key = JSON.stringify([row.product_id, row.product_name, row.product_sku]);
    const entry = items.get(key) ?? {
      row: {
        product_id: String(row.product_id),
        product_name: String(row.product_name),
        product_sku: row.product_sku,
        quantity: 0,
        net_item_sales: 0,
      },
      quantity: new Decimal(0),
      net: new Decimal(0),
    };
    entry.quantity = entry.quantity.plus(Number(row.quantity) || 0);
    entry.net = entry.net.plus(money(row.subtotal));
    items.set(key, entry);
  }

  return {
    summary: {
      paid_bill_count: bills.length,
      gross_collected: collected.toNumber(),
      // There is no refunds table yet.
      refunds_issued: 0,
      net_collected: collected.toNumber(),
      tax_total: tax.toNumber(),
      discount_total: discount.toNumber(),
      payment_methods: [...methods]
        .map(([method, { count, total }]) => ({ method, count, total: total.toNumber() }))
        .sort((a, b) => b.total - a.total || a.method.localeCompare(b.method)),
    },
    daily,
    items: [...items.values()].map(({ row, quantity, net }) => ({
      ...row,
      quantity: quantity.toNumber(),
      net_item_sales: net.toNumber(),
    })),
  };
}
