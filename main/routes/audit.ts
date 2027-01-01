/** The activity log (docs/design/money.md 12). Mounted behind `audit.view`; there is no way to change it. */
import { Router, type Request, type Response } from 'express';
import { dayBoundsInTimezone } from '../../shared/business-date';
import type { AuditEntry } from '../../shared/money-types';
import { getDatabase } from '../db';
import { storeContext } from '../services/store-context';

const PAGE_SIZE = 50;

/** Every entry with the name of its record as it is now, or else as it was written, and of who approved it. */
const ENTRIES = `(SELECT a.*, a.rowid AS row, (SELECT name FROM users WHERE id = a.approved_by) AS approver,
    COALESCE(CASE a.entity
      WHEN 'bill' THEN (SELECT bill_number FROM bills WHERE id = a.entity_id)
      WHEN 'order' THEN (SELECT order_number FROM orders WHERE id = a.entity_id)
      WHEN 'order_item' THEN (SELECT i.product_name || ' · ' || o.order_number FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.id = a.entity_id)
      WHEN 'customer' THEN (SELECT name FROM customers WHERE id = a.entity_id)
      WHEN 'appointment' THEN (SELECT COALESCE(c.name, v.customer_name) FROM appointments v LEFT JOIN customers c ON c.id = v.customer_id
        WHERE v.id = a.entity_id)
      WHEN 'staff' THEN (SELECT name FROM staff WHERE id = a.entity_id)
      WHEN 'payout' THEN (SELECT s.name FROM payouts p JOIN staff s ON s.id = p.staff_id WHERE p.id = a.entity_id)
      WHEN 'user' THEN COALESCE((SELECT name FROM staff WHERE id = a.entity_id), (SELECT name FROM users WHERE id = a.entity_id))
      WHEN 'refund' THEN (SELECT number FROM refunds WHERE id = a.entity_id)
      WHEN 'product' THEN (SELECT name FROM products WHERE id = a.entity_id)
      WHEN 'addon' THEN (SELECT name FROM addons WHERE id = a.entity_id)
      WHEN 'stock_purchase' THEN (SELECT number FROM stock_purchases WHERE id = a.entity_id)
      WHEN 'prepaid_plan' THEN (SELECT name FROM prepaid_plans WHERE id = a.entity_id)
      WHEN 'prepaid' THEN (SELECT p.name || COALESCE(' · ' || c.name, '') FROM prepaid p LEFT JOIN customers c ON c.id = p.customer_id
        WHERE p.id = a.entity_id)
    END,
    CASE WHEN json_valid(a.after) THEN json_extract(a.after, '$.name') END,
    CASE WHEN json_valid(a.before) THEN json_extract(a.before, '$.name') END) AS subject
  FROM audit_log a)`;

const SEARCHED = ['user_name', 'subject', 'reason', 'approver', 'before', 'after'];

class BadFilter extends Error {}

/** The WHERE clause of the filters. The dates are the store's business days, both included. */
function filtered(query: Request['query']): { where: string; values: string[] } {
  const parts: string[] = [];
  const values: string[] = [];
  const text = (key: string) => (typeof query[key] === 'string' ? (query[key] as string).trim() : '');
  const add = (part: string, ...given: string[]) => { parts.push(part); values.push(...given); };

  for (const [key, operator, end] of [['from', '>=', 0], ['to', '<', 1]] as const) {
    const date = text(key);
    if (!date) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new BadFilter('Choose a valid date');
    const { timezone, businessDayStart } = storeContext();
    add(`datetime(at) ${operator} ?`, dayBoundsInTimezone(date, timezone, businessDayStart)[end]);
  }
  if (text('user')) add('user_id = ?', text('user'));
  if (text('action')) add('action = ?', text('action'));
  if (text('q')) {
    const like = `%${text('q').replace(/[\\%_]/g, '\\$&')}%`;
    add(`(${SEARCHED.map((column) => `${column} LIKE ? ESCAPE '\\'`).join(' OR ')})`, ...SEARCHED.map(() => like));
  }
  return { where: parts.length ? `WHERE ${parts.join(' AND ')}` : '', values };
}

const parsed = (value: string | null): unknown => {
  try { return value ? JSON.parse(value) : null; } catch { return null; }
};

/** Newest first. */
function entries(where: string, values: string[], limit = '') {
  const rows = getDatabase().prepare(`SELECT * FROM ${ENTRIES} ${where} ORDER BY at DESC, row DESC ${limit}`).all(...values) as
    (AuditEntry & { row: number; approver: string | null; subject: string | null })[];
  return rows.map(({ row: _row, before, after, ...entry }) => ({ ...entry, before: parsed(before), after: parsed(after) }));
}

const handle = (work: (req: Request) => unknown) => (req: Request, res: Response): void => {
  try {
    res.json(work(req));
  } catch (error: any) {
    res.status(error instanceof BadFilter ? 400 : 500).json({ error: error.message });
  }
};

const router = Router();

router.get('/', handle((req) => {
  const db = getDatabase();
  const { where, values } = filtered(req.query);
  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM ${ENTRIES} ${where}`).get(...values) as { total: number };
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
  return {
    entries: entries(where, values, `LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`),
    total, page, pages,
    // Of the whole log, for the filters.
    people: db.prepare('SELECT user_id AS id, MAX(user_name) AS name FROM audit_log WHERE user_id IS NOT NULL GROUP BY user_id ORDER BY name').all(),
    actions: db.prepare('SELECT DISTINCT action FROM audit_log ORDER BY action').pluck().all(),
  };
}));

/** Everything the filters match, for the download. The screen writes the file, in its own words. */
router.get('/export', handle((req) => {
  const { where, values } = filtered(req.query);
  return { entries: entries(where, values) };
}));

export const auditRoutes = router;
