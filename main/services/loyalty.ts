/**
 * Loyalty points (docs/design/money.md 2). The ledger is the truth: a client's balance is the sum of its
 * `points`, and `customers.loyalty_points` is a copy written with every entry. `amount` is what the points were
 * worth in money. Spending and taking away use the oldest points first.
 */
import Decimal from 'decimal.js';
import type { PointEntry, PointReason } from '../../shared/money-types';
import { PACKAGE_METHOD } from '../../shared/prepaid-types';
import { getAllSettings, getDatabase, now, parseDbTimestamp, withTxn } from '../db';
import { audit } from './audit';
import { fromMinorUnits as money, OrderInputError, toMinorUnits as units } from './order-totals';

export function loyaltySettings() {
  const s = getAllSettings();
  const number = (value: string | undefined, fallback: number) => {
    const parsed = Number(value || NaN);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  };
  return {
    loyalty_enabled: s.loyalty_enabled === 'true',
    loyalty_expiry_days: number(s.loyalty_expiry_days, 365),
    loyalty_points_per_rs: number(s.loyalty_points_per_rs, 0.01),
    loyalty_redeem_value: number(s.loyalty_redeem_value, 1) || 1,
  };
}

const balanceOf = (customerId: string) => (getDatabase().prepare('SELECT COALESCE(SUM(points), 0) AS n FROM loyalty_ledger WHERE customer_id = ?')
  .get(customerId) as { n: number }).n;

function copyBalance(customerId: string): void {
  getDatabase().prepare('UPDATE customers SET loyalty_points = ? WHERE id = ?').run(balanceOf(customerId), customerId);
}

interface Entry {
  customerId: string;
  points: number;
  reason: PointReason;
  billId?: number | null;
  refundId?: number | null;
  userId?: string | null;
  description?: string | null;
  /** The money paid, for spending; else what the points are worth. */
  amount?: number;
}

/** The only place an entry is made. Points that come in get a fresh expiry. */
function addEntry(entry: Entry): void {
  const settings = loyaltySettings();
  const days = settings.loyalty_expiry_days;
  const expires = entry.points > 0 && days > 0 ? new Date(Date.now() + days * 86_400_000).toISOString() : null;
  const at = now();
  getDatabase().prepare(`INSERT INTO loyalty_ledger
      (customer_id, bill_id, type, amount, description, expires_at, points, reason, refund_id, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    entry.customerId, entry.billId ?? null, entry.points < 0 ? 'debit' : 'credit',
    entry.amount ?? new Decimal(Math.abs(entry.points)).mul(settings.loyalty_redeem_value).toNumber(),
    entry.description ?? null, expires, entry.points, entry.reason, entry.refundId ?? null, entry.userId ?? null, at, at,
  );
  copyBalance(entry.customerId);
}

interface Lot { left: number; expires: number }

/** The earned points that are still unused, in the order they are used. */
function unused(customerId: string): Lot[] {
  const rows = getDatabase().prepare('SELECT points, reason, expires_at, created_at FROM loyalty_ledger WHERE customer_id = ? ORDER BY id')
    .all(customerId) as PointEntry[];
  const lots: Lot[] = [];
  // Taken away when there was nothing left; later points make it up first.
  let owed = 0;
  for (const row of rows) {
    if (row.points > 0) {
      const paid = Math.min(owed, row.points);
      owed -= paid;
      lots.push({ left: row.points - paid, expires: row.expires_at ? parseDbTimestamp(row.expires_at).getTime() : Infinity });
      continue;
    }
    const at = parseDbTimestamp(row.created_at).getTime();
    let take = -row.points;
    for (const lot of lots) {
      // An expiry entry uses up what had run out by then; everything else what had not.
      if ((lot.expires <= at) !== (row.reason === 'expire')) continue;
      const used = Math.min(take, lot.left);
      lot.left -= used;
      take -= used;
    }
    owed += take;
  }
  return lots.filter((lot) => lot.left > 0);
}

/** Writes what has run out since last time, and gives the lots that are left. Call inside a transaction. */
function expire(customerId: string): Lot[] {
  const lots = unused(customerId);
  const gone = lots.filter((lot) => lot.expires <= Date.now()).reduce((sum, lot) => sum + lot.left, 0);
  if (gone > 0) addEntry({ customerId, points: -gone, reason: 'expire' });
  return lots.filter((lot) => lot.expires > Date.now());
}

const worthOf = (balance: number) => money(new Decimal(Math.max(0, balance)).mul(loyaltySettings().loyalty_redeem_value)
  .mul(units(1)).floor().toNumber());

const clientExists = (customerId: unknown) => !!getDatabase().prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId);

/** A client's balance, what it can pay, what runs out next and the latest entries. */
export function pointsWallet(customerId: string) {
  return withTxn(() => {
    const lots = expire(customerId);
    const balance = balanceOf(customerId);
    const first = lots.reduce((soonest, lot) => Math.min(soonest, lot.expires), Infinity);
    const entries = getDatabase().prepare(`SELECT l.*, b.bill_number FROM loyalty_ledger l LEFT JOIN bills b ON b.id = l.bill_id
      WHERE l.customer_id = ? ORDER BY l.id DESC LIMIT 50`).all(customerId) as (PointEntry & { bill_number: string | null; description: string | null })[];
    return {
      balance,
      worth: worthOf(balance),
      next_expiry: first === Infinity || balance <= 0 ? null : {
        points: Math.min(balance, lots.filter((lot) => lot.expires === first).reduce((sum, lot) => sum + lot.left, 0)),
        at: new Date(first).toISOString(),
      },
      transactions: entries,
    };
  });
}

/** Pays `amount` of a bill with points. Call inside the payment's transaction. */
export function redeemPoints(customerId: string | null, billId: number, amount: number): void {
  if (!customerId || !clientExists(customerId)) throw new OrderInputError('Customer not found for a points payment');
  expire(customerId);
  const balance = worthOf(balanceOf(customerId));
  if (units(amount) > units(balance)) throw new OrderInputError('Insufficient wallet balance', 400, { balance });
  const points = new Decimal(amount).div(loyaltySettings().loyalty_redeem_value).ceil().toNumber();
  if (points) addEntry({ customerId, billId, points: -points, reason: 'redeem', amount });
}

const billOf = (billId: number) => getDatabase().prepare('SELECT id, customer_id, total, payment_status FROM bills WHERE id = ?')
  .get(billId) as { id: number; customer_id: string | null; total: number; payment_status: string };

/** What was paid with points, less corrections and not counting refunds. Minor units. */
const paidWithPoints = (billId: number) => units((getDatabase()
  .prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE bill_id = ? AND method = 'wallet' AND kind != 'refund'")
  .get(billId) as { n: number }).n);

/** What the package method paid; a refund of it is counted apart. Minor units. */
const paidByPackage = (billId: number, refunds = false) => units((getDatabase()
  .prepare(`SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE bill_id = ? AND method = ? AND (kind = 'refund') = ?`)
  .get(billId, PACKAGE_METHOD, refunds ? 1 : 0) as { n: number }).n);

/** The lines of a bill that sell a voucher: their value earns when it is spent. Minor units, less what is refunded of them. */
function voucherSales(billId: number): { total: number; refunded: number } {
  const row = getDatabase().prepare(`SELECT COALESCE(SUM(i.total), 0) AS total,
      COALESCE(SUM((SELECT SUM(l.amount) FROM refund_lines l WHERE l.order_item_id = i.id)), 0) AS refunded
    FROM bills b JOIN order_items i ON i.order_id = b.order_id JOIN products p ON p.id = i.product_id
    WHERE b.id = ? AND p.sells = 'voucher' AND i.status <> 'cancelled'`).get(billId) as { total: number; refunded: number };
  return { total: units(row.total), refunded: units(row.refunded) };
}

/** The part of a bill that earns points: its total less what points and packages paid, and less vouchers sold. Minor units. */
export const earningBase = (billId: number) =>
  Math.max(0, units(billOf(billId).total) - paidWithPoints(billId) - paidByPackage(billId) - voucherSales(billId).total);

const pointsFor = (base: number) => {
  const { loyalty_enabled, loyalty_points_per_rs } = loyaltySettings();
  return loyalty_enabled ? new Decimal(money(base)).mul(loyalty_points_per_rs).floor().toNumber() : 0;
};

/** What the entries of a bill add up to, by what made them. */
function billPoints(billId: number, where: string): number {
  return (getDatabase().prepare(`SELECT COALESCE(SUM(points), 0) AS n FROM loyalty_ledger WHERE bill_id = ? AND ${where}`)
    .get(billId) as { n: number }).n;
}

const EARNED = "reason IN ('earn', 'take_back') AND refund_id IS NULL";

/** The points a paid bill earned, for the screen. */
export const pointsEarned = (billId: number) => billPoints(billId, EARNED);

/** A bill has been paid. */
export function earnPoints(billId: number): void {
  const bill = billOf(billId);
  if (!bill.customer_id || !clientExists(bill.customer_id)) return;
  const points = pointsFor(earningBase(billId));
  if (points > 0) addEntry({ customerId: bill.customer_id, billId, points, reason: 'earn' });
}

/** A payment by points was a mistake: its points come back. Call inside the correction's transaction. */
export function undoRedeem(billId: number, amount: number): void {
  const row = getDatabase().prepare(`SELECT customer_id, points FROM loyalty_ledger WHERE bill_id = ? AND reason = 'redeem'
    AND ABS(amount - ?) < 0.0005 ORDER BY id DESC LIMIT 1`).get(billId, amount) as { customer_id: string; points: number } | undefined;
  if (row) addEntry({ customerId: row.customer_id, billId, points: -row.points, reason: 'give_back', amount });
}

/** A correction moved money to or from points, so a paid bill earns on another sum. `before` is the old one. */
export function reearnPoints(billId: number, before: number): void {
  const bill = billOf(billId);
  const base = earningBase(billId);
  if (bill.payment_status !== 'paid' || base === before || !bill.customer_id || !clientExists(bill.customer_id)) return;
  const earned = pointsEarned(billId);
  // A bill paid while points were off stays without.
  if (!earned && pointsFor(before) > 0) return;
  const { loyalty_points_per_rs } = loyaltySettings();
  const target = earned ? new Decimal(money(base)).mul(loyalty_points_per_rs).floor().toNumber() : pointsFor(base);
  if (target !== earned) {
    expire(bill.customer_id);
    addEntry({ customerId: bill.customer_id, billId, points: target - earned, reason: target > earned ? 'earn' : 'take_back' });
  }
}

/** `part` of `whole` of some points, rounded down; the last part takes the rest. */
const share = (points: number, part: number, whole: number) =>
  (part >= whole ? points : new Decimal(points).mul(part).div(whole).floor().toNumber());

/** A refund has been made: points spent come back and points earned are taken back, in proportion. */
export function returnPoints(refundId: number): void {
  const db = getDatabase();
  const { bill_id: billId } = db.prepare('SELECT bill_id FROM refunds WHERE id = ?').get(refundId) as { bill_id: number };
  const bill = billOf(billId);
  const customerId = bill.customer_id;
  if (!customerId || !clientExists(customerId)) return;
  expire(customerId);

  // Worked out on the running totals, so that several part refunds add up exactly.
  const refundedToPoints = -units((db.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE bill_id = ? AND method = 'wallet' AND kind = 'refund'")
    .get(billId) as { n: number }).n);
  const spent = -billPoints(billId, "(reason = 'redeem' OR (reason = 'give_back' AND refund_id IS NULL))");
  const back = refundedToPoints > 0
    ? share(spent, refundedToPoints, paidWithPoints(billId)) - billPoints(billId, "reason = 'give_back' AND refund_id IS NOT NULL")
    : 0;
  if (back > 0) addEntry({ customerId, billId, refundId, points: back, reason: 'give_back' });

  const refunded = (db.prepare('SELECT total FROM refunds WHERE bill_id = ?').all(billId) as { total: number }[])
    .reduce((sum, row) => sum + units(row.total), 0);
  // Nothing was earned on what a package paid or on a voucher sold, so their refunds take nothing back.
  const vouchers = voucherSales(billId);
  const pack = paidByPackage(billId);
  const take = share(pointsEarned(billId), refunded + paidByPackage(billId, true) - vouchers.refunded, units(bill.total) - pack - vouchers.total)
    + billPoints(billId, "reason = 'take_back' AND refund_id IS NOT NULL");
  if (take > 0) addEntry({ customerId, billId, refundId, points: -take, reason: 'take_back' });
}

/** A change by hand, with why. */
export function adjustPoints(customerId: string, userId: string, body: any): void {
  const points = typeof body?.points === 'number' ? body.points : NaN;
  if (!Number.isSafeInteger(points) || points === 0 || Math.abs(points) > 1_000_000) throw new OrderInputError('Enter a whole number of points');
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
  if (!reason) throw new OrderInputError('A reason is required');

  withTxn(() => {
    if (!clientExists(customerId)) throw new OrderInputError('Customer not found', 404);
    expire(customerId);
    const before = balanceOf(customerId);
    if (points < 0 && before + points < 0) throw new OrderInputError('That is more points than the client has');
    addEntry({ customerId, points, reason: 'adjust', userId, description: reason });
    audit({ userId, action: 'points.adjusted', entity: 'customer', entityId: customerId, reason, before: { points: before }, after: { points: before + points } });
  });
}

/** Compares the copy on the client with the entries, and puts the copy right. */
export function checkPoints(customerId: string, userId: string): { balance: number; was: number } {
  return withTxn(() => {
    const client = getDatabase().prepare('SELECT loyalty_points FROM customers WHERE id = ?').get(customerId) as { loyalty_points: number } | undefined;
    if (!client) throw new OrderInputError('Customer not found', 404);
    const was = client.loyalty_points || 0;
    const balance = balanceOf(customerId);
    if (was !== balance) {
      copyBalance(customerId);
      audit({ userId, action: 'points.checked', entity: 'customer', entityId: customerId, before: { points: was }, after: { points: balance } });
    }
    return { balance, was };
  });
}
