/**
 * In-app reports. Money comes from the same dataset as the RevFlo reports, so both show the same
 * figure: money counts on the store's business day on which it moved, and a refund on the day it was made.
 */
import { Router, Request, Response } from 'express';
import { dayBoundsInTimezone } from '../../shared/business-date';
import { getDatabase, parseDbTimestamp } from '../db';
import { buildSalesDataset, prepaidReport, salesRegister, staffWork, windowOf } from '../services/sales-dataset';
import { appointmentsReport, itemsReport, taxReport } from '../services/sales-reports';
import { PEOPLE } from '../services/staff';
import { storeContext } from '../services/store-context';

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

function rangeParams(req: Request, today: string, [start, end] = ['start_date', 'end_date']): [string, string] {
  const to = dateParam(req.query[end], today);
  const from = dateParam(req.query[start], to < today ? to : today);
  if (from > to) throw new BadRequest(`${start} must not be after ${end}`);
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
  const { net_collected, advance } = buildSalesDataset(ctx.today, ctx.today, ctx).summary;
  return {
    sales: net_collected,
    ...(advance ? { advance } : {}),
    runningOrders: count(`'pending', 'in-service'`),
    pendingOrders: count(`'pending'`),
  };
}));

/** The business day now, for choosing periods. */
router.get('/today', handle(() => ({ today: storeContext().today })));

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
      bills: { count: sales.paid_bill_count, total: sales.gross_collected, refunded: sales.refunds_issued, collected: sales.net_collected },
      customers: {
        new: (db.prepare(`SELECT COUNT(*) AS n FROM customers WHERE ${during('created_at')}`).get(period) as { n: number }).n,
      },
      ordersByStatus: db.prepare(`
        SELECT status, COUNT(*) AS count FROM orders WHERE ${during('created_at')} GROUP BY status
      `).all(period),
      topPaymentMethods: sales.payment_methods,
      ...(sales.advance ? { advance: sales.advance } : {}),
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
      collected: day.gross_collected,
      refunded: day.refunds_issued,
      sales: day.net_collected,
    })),
    byPaymentMethod: sales.summary.payment_methods,
    summary: {
      total_revenue: sales.summary.net_collected,
      total_orders: sales.summary.paid_bill_count,
      new_customers: count(`SELECT COUNT(*) AS n FROM customers WHERE ${during('created_at')}`),
      start_date: from,
      end_date: to,
      ...(sales.summary.advance ? { advance: sales.summary.advance } : {}),
    },
  };
}));

/** Work done by each person on paid bills, as the client paid for it, less refunds of the period. */
router.get('/staff-performance', handle((req) => {
  const ctx = storeContext();
  const [from, to] = periodParams(req, ctx.today);
  const work = staffWork(from, to, ctx);
  const people = getDatabase().prepare(`SELECT id, name, role, does_services, is_active FROM ${PEOPLE} people`).all() as any[];
  return {
    performance: people
      .filter((person) => (person.does_services && person.is_active) || work.has(person.id))
      .map(({ id, name, role }) => ({ id, name, role, services_performed: work.get(id)?.quantity ?? 0, total_sales: work.get(id)?.sales ?? 0 }))
      .sort((a, b) => b.total_sales - a.total_sales || a.name.localeCompare(b.name)),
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

/** Bills and credit notes with tax: `from` to `to`. */
router.get('/register', handle((req) => {
  const ctx = storeContext();
  const [from, to] = rangeParams(req, ctx.today, ['from', 'to']);
  return { ...salesRegister(from, to, ctx), from, to };
}));

for (const [path, report] of [['/items', itemsReport], ['/tax', taxReport], ['/appointments', appointmentsReport]] as const) {
  router.get(path, handle((req) => {
    const ctx = storeContext();
    const [from, to] = rangeParams(req, ctx.today, ['from', 'to']);
    return report(from, to, ctx);
  }));
}

router.get('/prepaid', handle((req) => {
  const ctx = storeContext();
  const [from, to] = rangeParams(req, ctx.today, ['from', 'to']);
  return prepaidReport(from, to, ctx);
}));

export const reportRoutes = router;
