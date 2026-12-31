/**
 * In-app reports. Money comes from the same dataset as the RevFlo reports, so both show the same
 * figure: a bill counts on the store's business day on which it was paid in full.
 */
import Decimal from 'decimal.js';
import { Router, Request, Response } from 'express';
import { dayBoundsInTimezone } from '../../shared/business-date';
import { getDatabase, parseDbTimestamp } from '../db';
import { buildSalesDataset, windowOf } from '../services/sales-dataset';
import { PEOPLE } from '../services/staff';
import { storeContext } from '../services/store-context';
import { notBuilt } from './not-built';

const router = Router();
const MAX_DAYS = 1096;
const DAY_MS = 86_400_000;

class BadRequest extends Error {}

function dateParam(value: unknown, fallback: string): string {
  if (value === undefined || value === '') return fallback;
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new BadRequest('Dates must be in the form YYYY-MM-DD');
  }
  return value as string;
}

function rangeParams(req: Request, today: string): [string, string] {
  const to = dateParam(req.query.end_date, today);
  const from = dateParam(req.query.start_date, to < today ? to : today);
  if (from > to) throw new BadRequest('start_date must not be after end_date');
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS >= MAX_DAYS) throw new BadRequest('The date range is too long');
  return [from, to];
}

/** One `date`, or `start_date` to `end_date`; today when neither is given. */
function periodParams(req: Request, today: string): [string, string] {
  if (req.query.date === undefined || req.query.date === '') return rangeParams(req, today);
  const date = dateParam(req.query.date, today);
  return [date, date];
}

/** The moment on `date` that is as far into its business day as now is into today's. */
function sameTimeOn(date: string, ctx: ReturnType<typeof storeContext>): string {
  const startOf = (day: string) => parseDbTimestamp(dayBoundsInTimezone(day, ctx.timezone, ctx.businessDayStart)[0]).getTime();
  return new Date(startOf(date) + Date.now() - startOf(ctx.today)).toISOString().slice(0, 19).replace('T', ' ');
}

// datetime() because timestamps are stored both as ISO and as `YYYY-MM-DD HH:MM:SS`.
const during = (column: string) => `datetime(${column}) >= @start AND datetime(${column}) < @end`;

const handle = (build: (req: Request) => unknown) => (req: Request, res: Response) => {
  try {
    res.json(build(req));
  } catch (error: any) {
    res.status(error instanceof BadRequest ? 400 : 500).json({ error: error.message });
  }
};

router.get('/daily-stats', handle(() => {
  const ctx = storeContext();
  const count = (statuses: string) =>
    (getDatabase().prepare(`SELECT COUNT(*) AS n FROM orders WHERE status IN (${statuses})`).get() as { n: number }).n;
  return {
    sales: buildSalesDataset(ctx.today, ctx.today, ctx).summary.net_collected,
    runningOrders: count(`'pending', 'in-service'`),
    pendingOrders: count(`'pending'`),
  };
}));

/** With `so_far=1` the last day stops at the present time of day. */
router.get('/summary', handle((req) => {
  const store = storeContext();
  const db = getDatabase();
  const [from, to] = periodParams(req, store.today);
  const ctx = req.query.so_far === '1' ? { ...store, until: sameTimeOn(to, store) } : store;
  const period = windowOf(from, to, ctx);
  const sales = buildSalesDataset(from, to, ctx).summary;
  return {
    today: ctx.today,
    summary: {
      start_date: from,
      end_date: to,
      orders: db.prepare(`
        SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total
        FROM orders WHERE status != 'cancelled' AND ${during('created_at')}
      `).get(period),
      bills: { count: sales.paid_bill_count, total: sales.gross_collected, collected: sales.net_collected },
      customers: {
        new: (db.prepare(`SELECT COUNT(*) AS n FROM customers WHERE ${during('created_at')}`).get(period) as { n: number }).n,
      },
      ordersByStatus: db.prepare(`
        SELECT status, COUNT(*) AS count FROM orders WHERE ${during('created_at')} GROUP BY status
      `).all(period),
      topPaymentMethods: sales.payment_methods,
    },
  };
}));

router.get('/sales', handle((req) => {
  const ctx = storeContext();
  const db = getDatabase();
  const [from, to] = rangeParams(req, ctx.today);
  const range = windowOf(from, to, ctx);
  const sales = buildSalesDataset(from, to, ctx);
  const count = (sql: string) => (db.prepare(sql).get(range) as { n: number }).n;
  return {
    dailySales: sales.daily.map((day) => ({
      date: day.business_date,
      orders: day.paid_bill_count,
      sales: day.net_collected,
    })),
    byPaymentMethod: sales.summary.payment_methods,
    summary: {
      total_revenue: sales.summary.net_collected,
      total_orders: sales.summary.paid_bill_count,
      new_customers: count(`SELECT COUNT(*) AS n FROM customers WHERE ${during('created_at')}`),
      start_date: from,
      end_date: to,
    },
  };
}));

/** Work done by each person on paid bills, before order discounts. Lines without a person go to the ticket's stylist. */
router.get('/staff-performance', handle((req) => {
  const ctx = storeContext();
  const [from, to] = periodParams(req, ctx.today);
  const rows = getDatabase().prepare(`
    WITH work AS (
      SELECT COALESCE(oi.performed_by_user_id, o.stylist_id) AS user_id, oi.quantity, oi.subtotal
      FROM bills b
      JOIN orders o ON o.id = b.order_id
      JOIN order_items oi ON oi.order_id = o.id
      WHERE ${during('b.paid_at')} AND COALESCE(oi.status, '') != 'cancelled'
    )
    SELECT u.id, u.name, u.role,
      COALESCE(SUM(w.quantity), 0) AS services_performed,
      COALESCE(SUM(w.subtotal), 0) AS total_sales
    FROM ${PEOPLE} u LEFT JOIN work w ON w.user_id = u.id
    WHERE (u.does_services = 1 AND u.is_active = 1) OR w.user_id IS NOT NULL
    GROUP BY u.id, u.name, u.role
    ORDER BY total_sales DESC, u.name
  `).all(windowOf(from, to, ctx)) as { total_sales: number }[];
  return {
    performance: rows.map((row) => ({
      ...row,
      total_sales: new Decimal(row.total_sales).toDecimalPlaces(ctx.fractionDigits, Decimal.ROUND_HALF_UP).toNumber(),
    })),
    start_date: from,
    end_date: to,
  };
}));

router.get('/top-services', handle((req) => {
  const ctx = storeContext();
  const [from, to] = rangeParams(req, ctx.today);
  return {
    topServices: buildSalesDataset(from, to, ctx).items
      .sort((a, b) => b.net_item_sales - a.net_item_sales || a.product_name.localeCompare(b.product_name))
      .slice(0, 20)
      .map((item) => ({ product_name: item.product_name, quantity: item.quantity, revenue: item.net_item_sales })),
    start_date: from,
    end_date: to,
  };
}));

router.get('/register', notBuilt);

export const reportRoutes = router;
