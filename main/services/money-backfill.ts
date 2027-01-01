/** Makes the v9 rows from older data. Run by the migration and after importing an older file; safe to run again. */
import type Database from 'better-sqlite3';
import { businessDateForInstant, normalizeBusinessDayStartTime } from '../../shared/business-date';
import { BEFORE_CASH_DAYS } from '../../shared/money-types';

/** Payment lists that an old fault wrote as `{…},{…}`, sometimes twice; null when the amounts cannot be told. */
export function repairPaymentDetails(details: string, paidAmount: number): any[] | null {
  let parsed: any[];
  try { parsed = JSON.parse('[' + String(details).replace(/\}\s*,\s*\{/g, '},{') + ']'); } catch { return null; }
  if (!Array.isArray(parsed)) return null;
  const deduped: any[] = [];
  for (const p of parsed) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.method === p.method && prev.amount === p.amount && prev.timestamp === p.timestamp) continue;
    deduped.push(p);
  }
  const matches = (list: any[]) => Math.abs(list.reduce((sum, p) => sum + (Number(p.amount) || 0), 0) - paidAmount) <= 0.02;
  return matches(deduped) ? deduped : matches(parsed) ? parsed : null;
}

function paymentList(details: string | null, paidAmount: number): any[] {
  if (!details) return [];
  try {
    const parsed = JSON.parse(details);
    return (Array.isArray(parsed) ? parsed : [parsed]).filter((entry) => entry && typeof entry === 'object');
  } catch {
    return repairPaymentDetails(details, paidAmount) ?? [];
  }
}

export function backfillMoney(db: Database.Database): void {
  const setting = (key: string) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string | null } | undefined)?.value;
  backfillPayments(db, setting('timezone')?.trim() || 'UTC', normalizeBusinessDayStartTime(setting('business_day_start_time')));
  // Stores that never saved a value get 1, the default from v9 on.
  const value = Number(setting('loyalty_redeem_value'));
  backfillPoints(db, value > 0 ? value : 1);
  db.exec(`
    UPDATE order_items SET list_price = unit_price WHERE list_price IS NULL;
    INSERT OR IGNORE INTO order_item_staff (order_item_id, staff_id, share)
      SELECT i.id, i.performed_by_user_id, 100 FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE i.performed_by_user_id != '' AND i.status != 'cancelled' AND o.status != 'cancelled'
        AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.order_id = o.id AND b.payment_status = 'paid');
  `);
}

function backfillPayments(db: Database.Database, timezone: string, startTime: string): void {
  const bills = db.prepare(`SELECT id, paid_amount, payment_details, paid_at, updated_at, created_at FROM bills
    WHERE (payment_details != '' OR paid_amount > 0) AND id NOT IN (SELECT bill_id FROM payments)`).all() as any[];
  const insert = db.prepare(`INSERT INTO payments (bill_id, kind, method, amount, at, business_date, cash_day_id, transaction_id, note)
    VALUES (?, 'payment', ?, ?, ?, ?, '${BEFORE_CASH_DAYS}', ?, ?)`);
  // Timestamps are stored as ISO or as `YYYY-MM-DD HH:MM:SS`, both UTC.
  const parse = (value: unknown) => new Date(typeof value !== 'string' ? NaN
    : /^\d{4}-\d{2}-\d{2} /.test(value) ? `${value.replace(' ', 'T')}Z` : value);
  // A zone this computer does not know must not stop the app from opening.
  let zone = timezone;
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); } catch { zone = 'UTC'; }

  for (const bill of bills) {
    const add = (method: unknown, amount: number, time: unknown, reference: unknown, note: unknown) => {
      const at = [time, bill.paid_at, bill.updated_at, bill.created_at].map(parse).find((date) => !Number.isNaN(date.getTime())) ?? new Date();
      insert.run(bill.id, String(method || 'unknown'), amount, at.toISOString(),
        businessDateForInstant({ instant: at, timezone: zone, startTime }),
        reference ? String(reference) : null, note ? String(note) : null);
    };
    let listed = 0;
    for (const entry of paymentList(bill.payment_details, bill.paid_amount || 0)) {
      const amount = Number(entry.amount) || 0;
      listed += amount;
      add(entry.method, amount, entry.timestamp, entry.transaction_id, entry.notes);
    }
    // The rows must add up to what was paid, also when the list is unreadable or short.
    const missing = (bill.paid_amount || 0) - listed;
    if (missing > 0.0005) add('unknown', Math.round(missing * 1000) / 1000, null, null, null);
  }
}

/**
 * Ledger amounts were money; points are that divided by the value of one point, rounded on each client's running
 * total. The amounts themselves stay. `customers.loyalty_points` becomes the sum of the entries; where it was
 * higher than what the ledger could still pay, an opening entry makes up the difference, so nobody loses points.
 */
function backfillPoints(db: Database.Database, value: number): void {
  const done = new Set((db.prepare('SELECT DISTINCT customer_id AS id FROM loyalty_ledger WHERE reason IS NOT NULL').all() as { id: string }[])
    .map((row) => row.id));
  const rows = db.prepare(`SELECT id, customer_id, type, amount FROM loyalty_ledger
    WHERE reason IS NULL AND type IN ('credit', 'debit') ORDER BY customer_id, id`).all() as any[];
  const update = db.prepare('UPDATE loyalty_ledger SET points = ?, reason = ? WHERE id = ?');
  let customer: string | undefined;
  let money = 0;
  let points = 0;
  for (const row of rows) {
    if (row.customer_id !== customer) [customer, money, points] = [row.customer_id, 0, 0];
    money += row.type === 'debit' ? -row.amount : row.amount;
    const total = Math.round(money / value);
    update.run(total - points, row.type === 'debit' ? 'redeem' : 'earn', row.id);
    points = total;
  }

  const clients = db.prepare(`SELECT c.id, COALESCE(c.loyalty_points, 0) AS saved,
      (SELECT COALESCE(SUM(CASE WHEN type = 'debit' THEN -amount
        WHEN type = 'credit' AND (expires_at IS NULL OR expires_at > datetime('now')) THEN amount ELSE 0 END), 0)
        FROM loyalty_ledger l WHERE l.customer_id = c.id) AS spendable
    FROM customers c WHERE COALESCE(c.loyalty_points, 0) != 0 OR c.id IN (SELECT customer_id FROM loyalty_ledger)`)
    .all() as { id: string; saved: number; spendable: number }[];
  const open = db.prepare(`INSERT INTO loyalty_ledger (customer_id, type, amount, description, points, reason, created_at, updated_at)
    VALUES (?, 'opening', ?, 'Opening balance', ?, 'opening', datetime('now'), datetime('now'))`);
  const copy = db.prepare(`UPDATE customers SET loyalty_points = (SELECT COALESCE(SUM(points), 0) FROM loyalty_ledger WHERE customer_id = ?)
    WHERE id = ?`);
  for (const { id, saved, spendable } of clients) {
    if (done.has(id)) continue;
    const difference = Math.round(saved) - Math.max(0, Math.round(spendable / value));
    if (difference > 0) open.run(id, difference * value, difference);
    copy.run(id, id);
  }
}
