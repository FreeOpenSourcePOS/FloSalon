/**
 * Who did each item, and what follows for their commission and tips (docs/design/money.md 6 and 7).
 * `writeCommission`, `reverseCommission` and `writeTips` expect to run inside the caller's transaction.
 */
import Decimal from 'decimal.js';
import type { CommissionBase, CommissionEntry, CommissionRule, TipEntry } from '../../shared/money-types';
import type { BillTips, PayPerson, Share, TicketStaff } from '../../shared/pay';
import { getDatabase, getSettingValue, now, withTxn } from '../db';
import { audit } from './audit';
import { lineMoney } from './line-money';
import { fromMinorUnits, OrderInputError, toMinorUnits } from './order-totals';
import { prepaidSettings } from './prepaid-plans';
import { PEOPLE } from './staff';
import { storeContext } from './store-context';
import { changeVisit, setPerson } from './visit-ticket';

const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);

/** `total` minor units in proportion to `weights`; the parts always add up to it. */
export function split(total: number, weights: number[]): number[] {
  let left = total;
  let rest = sum(weights);
  return weights.map((weight, index) => {
    const part = index === weights.length - 1 ? left : rest ? Math.round((left * weight) / rest) : 0;
    left -= part;
    rest -= weight;
    return part;
  });
}

export function people(): PayPerson[] {
  return (getDatabase().prepare(`SELECT id, name, is_active FROM ${PEOPLE} people WHERE role <> 'accountant' ORDER BY name`)
    .all() as { id: string; name: string; is_active: number }[]).map((row) => ({ ...row, is_active: !!row.is_active }));
}

/**
 * Who did an item. Stored shares begin with the main person; once the main person is changed elsewhere (ticket,
 * calendar, someone leaving) they no longer apply and the whole item is the new person's.
 */
export function itemStaff(itemId: number, mainId: string | null): Share[] {
  if (!mainId) return [];
  const rows = getDatabase().prepare('SELECT staff_id, share FROM order_item_staff WHERE order_item_id = ? ORDER BY rowid')
    .all(itemId) as Share[];
  return rows[0]?.staff_id === mainId ? rows : [{ staff_id: mainId, share: 100 }];
}

/** The people a request names with their shares, each known and named once. */
function named(input: unknown, known: PayPerson[]): Share[] {
  if (!Array.isArray(input)) throw new OrderInputError('Choose who did it');
  const shares = input.map((row: any) => ({ staff_id: String(row?.staff_id ?? ''), share: Number(row?.share) }));
  if (shares.some((row) => !(row.share > 0) || !Number.isFinite(row.share) || !known.some((person) => person.id === row.staff_id))) {
    throw new OrderInputError('Invalid share');
  }
  if (new Set(shares.map((row) => row.staff_id)).size !== shares.length) throw new OrderInputError('Choose each person once');
  return shares;
}

/** The only place `order_item_staff` is written (besides the backfill of old data). The first is the main person. */
export function setItemStaff(itemId: unknown, userId: string, body: any): TicketStaff {
  return withTxn(() => {
    const db = getDatabase();
    const item = db.prepare(`SELECT i.id, i.order_id, i.status, i.performed_by_user_id, o.status AS order_status, b.payment_status
      FROM order_items i JOIN orders o ON o.id = i.order_id LEFT JOIN bills b ON b.order_id = o.id WHERE i.id = ?`).get(itemId) as any;
    if (!item) throw new OrderInputError('Item not found', 404);
    if (item.status === 'cancelled' || item.order_status === 'cancelled') throw new OrderInputError('This item is cancelled', 409);
    if (item.order_status === 'completed' || item.payment_status === 'paid') throw new OrderInputError('This order is paid', 409);

    const current = itemStaff(item.id, item.performed_by_user_id);
    const shares = named(body?.staff, people().filter((person) => person.is_active || current.some((row) => row.staff_id === person.id)));
    if (shares.length > 2) throw new OrderInputError('Choose at most two people');
    if (shares.length && Math.abs(sum(shares.map((row) => row.share)) - 100) > 0.001) {
      throw new OrderInputError('The shares must add up to 100');
    }

    db.prepare('DELETE FROM order_item_staff WHERE order_item_id = ?').run(item.id);
    const insert = db.prepare('INSERT INTO order_item_staff (order_item_id, staff_id, share) VALUES (?, ?, ?)');
    for (const row of shares) insert.run(item.id, row.staff_id, row.share);

    const main = shares[0]?.staff_id ?? null;
    if (main !== (item.performed_by_user_id || null)) {
      setPerson(item.id, main);
      // The calendar follows, so both screens name the same person.
      const line = db.prepare("SELECT id, appointment_id FROM appointment_services WHERE order_item_id = ? AND status <> 'removed'")
        .get(item.id) as { id: string; appointment_id: string } | undefined;
      if (line && (!main || db.prepare('SELECT 1 FROM staff WHERE id = ?').get(main))) {
        changeVisit(line.appointment_id, userId, 'staff_changed', () => {
          db.prepare('UPDATE appointment_services SET staff_id = ?, requested = 0 WHERE id = ?').run(main, line.id);
          return { line: line.id, from: item.performed_by_user_id, to: main };
        });
      }
    }
    return ticketStaff(item.order_id);
  });
}

export function ticketStaff(orderId: unknown): TicketStaff {
  const items = getDatabase().prepare("SELECT id, performed_by_user_id FROM order_items WHERE order_id = ? AND status <> 'cancelled' ORDER BY id")
    .all(orderId) as { id: number; performed_by_user_id: string | null }[];
  return { people: people(), items: items.map((item) => ({ order_item_id: item.id, shares: itemStaff(item.id, item.performed_by_user_id) })) };
}

interface SoldItem {
  id: number;
  product_id: string;
  quantity: number;
  unit_price: number;
  list_price: number | null;
  subtotal: number;
  discount_amount: number;
  tax_type: string;
  tax_breakdown: string | null;
  performed_by_user_id: string | null;
  kind: string | null;
  category_id: string | null;
  sells: string | null;
  prepaid_group: number | null;
  prepaid_cover: number;
}

/**
 * What of a paid line a session or voucher covered that was taxed when sold: work that the bill no longer shows.
 * In minor units, as it was used; what is given back later is reversed by reverseCovered().
 */
function coveredValue(itemId: number): { amount: number; base: number } {
  const row = getDatabase().prepare(`SELECT COALESCE(-SUM(e.amount), 0) AS amount, COALESCE(-SUM(e.base), 0) AS base FROM prepaid_entries e
    JOIN prepaid p ON p.id = e.prepaid_id WHERE e.order_item_id = @itemId AND e.reason = 'used' AND p.tax_at = 'sale'
      AND (e.bill_id IS NOT NULL OR e.id > COALESCE((SELECT MAX(g.id) FROM prepaid_entries g
        WHERE g.order_item_id = @itemId AND g.reason = 'give_back'), 0))`)
    .get({ itemId }) as { amount: number; base: number };
  return { amount: toMinorUnits(row.amount), base: toMinorUnits(row.base) };
}

/** The lines of an order with what each came to. */
function soldLines(orderId: number) {
  const items = new Map((getDatabase().prepare(`SELECT i.id, i.product_id, i.quantity, i.unit_price, i.list_price, i.subtotal,
      i.discount_amount, i.tax_type, i.tax_breakdown, i.performed_by_user_id, p.kind, p.category_id, p.sells, i.prepaid_group, i.prepaid_cover
    FROM order_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = ?`).all(orderId) as SoldItem[])
    .map((item) => [item.id, item]));
  // Selling a package, membership or voucher earns nothing and takes no tip: that comes when the work is done.
  return lineMoney(orderId).filter((line) => !items.get(line.order_item_id)!.sells).map((line) => {
    const item = items.get(line.order_item_id)!;
    return { ...line, item, products: item.kind === 'retail', covered: coveredValue(line.order_item_id) };
  });
}

type SoldLine = ReturnType<typeof soldLines>[number];

/** The line at list price without tax, in minor units. */
function listBase({ item, net, base, covered }: SoldLine): number {
  const gross = new Decimal(item.subtotal).plus(item.discount_amount || 0).plus(item.prepaid_cover || 0)
    .plus(new Decimal(item.list_price ?? item.unit_price).minus(item.unit_price).mul(item.quantity));
  if (item.tax_type !== 'inclusive') return toMinorUnits(gross.toNumber());
  // A line given away has no tax to go by, so its rates are used.
  const rates = () => {
    const parts: { rate?: number }[] = JSON.parse(item.tax_breakdown || '[]') || [];
    return 1 / (1 + sum(parts.map((part) => Number(part.rate) || 0)) / 100);
  };
  return toMinorUnits(gross.mul(net > 0 ? base / net : covered.amount ? covered.base / covered.amount : rates()).toNumber());
}

/** The one rule that applies: own before everyone's, and the item before its category before all. */
function ruleFor(rules: CommissionRule[], staffId: string, { item, products }: SoldLine): CommissionRule | undefined {
  const targets: [CommissionRule['target'], string | null][] = [
    ['item', item.product_id], ['category', item.category_id], [products ? 'products' : 'services', null],
  ];
  for (const who of [staffId, null]) {
    for (const [target, id] of targets) {
      if (target === 'category' && !id) continue;
      const rule = rules.find((row) => row.staff_id === who && row.target === target && row.target_id === id);
      if (rule) return rule;
    }
  }
  return undefined;
}

export const commissionBase = (): CommissionBase =>
  (getSettingValue('commission_base') === 'before_discount' ? 'before_discount' : 'after_discount');

const insertEntry = (entry: Omit<CommissionEntry, 'id' | 'payout_id' | 'reason'>) => getDatabase().prepare(`INSERT INTO commission_entries
    (staff_id, bill_id, order_item_id, refund_id, business_date, at, share, base, rule_kind, rule_value, amount)
  VALUES (@staff_id, @bill_id, @order_item_id, @refund_id, @business_date, @at, @share, @base, @rule_kind, @rule_value, @amount)`)
  .run(entry);

/** One entry per person and line, with the rule as it is now, also when no rule applies. */
export function writeCommission(billId: number): void {
  const db = getDatabase();
  const { order_id } = db.prepare('SELECT order_id FROM bills WHERE id = ?').get(billId) as { order_id: number };
  const rules = db.prepare('SELECT * FROM commission_rules').all() as CommissionRule[];
  const beforeDiscount = commissionBase() === 'before_discount';
  const listForSessions = prepaidSettings().commission_prepaid === 'list_price';
  const { today } = storeContext();

  for (const line of soldLines(order_id)) {
    const shares = itemStaff(line.order_item_id, line.item.performed_by_user_id);
    if (!shares.length) continue;
    const weights = shares.map((row) => row.share);
    // Work done on a session counts at the session's value, or at list price where the owner chose that.
    const session = line.item.prepaid_group !== null;
    const atList = session ? listForSessions : beforeDiscount;
    const bases = split(atList ? listBase(line) : toMinorUnits(line.base) + line.covered.base, weights);
    shares.forEach(({ staff_id, share }, index) => {
      const rule = ruleFor(rules, staff_id, line);
      const amount = !rule ? 0 : rule.kind === 'percent'
        ? Math.round(new Decimal(bases[index]).mul(rule.value).div(100).toNumber())
        : split(toMinorUnits(new Decimal(rule.value).mul(line.item.quantity).toNumber()), weights)[index];
      insertEntry({
        staff_id, bill_id: billId, order_item_id: line.order_item_id, refund_id: null, business_date: today, at: now(), share,
        base: fromMinorUnits(bases[index]), rule_kind: rule?.kind ?? null, rule_value: rule?.value ?? null, amount: fromMinorUnits(amount),
      });
    });
  }
}

/** The part of a line's value that the bill still shows; the rest was covered and comes back with the session. */
function shownShare(itemId: number, base: number): number {
  const covered = coveredValue(itemId).base;
  return covered ? toMinorUnits(base) / (toMinorUnits(base) + covered) : 1;
}

/** What was used on a paid line is given back: so much of its commission goes, as a negative entry. */
export function reverseCovered(billId: number, itemId: number, given: number): void {
  const db = getDatabase();
  const { order_id } = db.prepare('SELECT order_id FROM bills WHERE id = ?').get(billId) as { order_id: number };
  const base = toMinorUnits(lineMoney(order_id).find((line) => line.order_item_id === itemId)?.base ?? 0);
  const total = base + coveredValue(itemId).base;
  const part = total ? given / total : 1;
  const written = db.prepare(`SELECT * FROM commission_entries
    WHERE bill_id = ? AND order_item_id = ? AND refund_id IS NULL AND base >= 0 AND amount >= 0 ORDER BY id`)
    .all(billId, itemId) as CommissionEntry[];
  for (const entry of written) {
    const baseBack = Math.round(toMinorUnits(entry.base) * part);
    const amount = Math.round(toMinorUnits(entry.amount) * part);
    if (!baseBack && !amount) continue;
    insertEntry({
      staff_id: entry.staff_id, bill_id: billId, order_item_id: itemId, refund_id: null, business_date: storeContext().today, at: now(),
      share: entry.share, base: fromMinorUnits(-baseBack), rule_kind: entry.rule_kind, rule_value: entry.rule_value,
      amount: fromMinorUnits(-amount),
    });
  }
}

/**
 * Takes back in proportion to what of each line has been refunded so far, so that several part refunds end at
 * exactly what was written.
 */
export function reverseCommission(refundId: number): void {
  const db = getDatabase();
  const refund = db.prepare('SELECT bill_id, order_id, business_date FROM refunds WHERE id = ?').get(refundId) as
    { bill_id: number; order_id: number; business_date: string } | undefined;
  if (!refund) return;
  const money = new Map(lineMoney(refund.order_id).map((line) => [line.order_item_id, line]));
  const lines = db.prepare('SELECT order_item_id FROM refund_lines WHERE refund_id = ?').all(refundId) as { order_item_id: number }[];

  for (const { order_item_id } of lines) {
    const entries = db.prepare('SELECT * FROM commission_entries WHERE bill_id = ? AND order_item_id = ? ORDER BY id')
      .all(refund.bill_id, order_item_id) as CommissionEntry[];
    // A negative entry without a refund is a session given back.
    const written = entries.filter((entry) => entry.refund_id === null && entry.base >= 0 && entry.amount >= 0);
    const line = money.get(order_item_id);
    const net = line && toMinorUnits(line.net);
    if (!written.length || !net) continue;
    const { refunded } = db.prepare(`SELECT SUM(l.amount) AS refunded FROM refund_lines l JOIN refunds r ON r.id = l.refund_id
      WHERE r.bill_id = ? AND l.order_item_id = ?`).get(refund.bill_id, order_item_id) as { refunded: number };
    const part = (toMinorUnits(refunded) / net) * shownShare(order_item_id, line!.base);
    const bases = written.map((entry) => toMinorUnits(entry.base));
    const baseBack = split(Math.round(sum(bases) * part), bases);

    written.forEach((entry, index) => {
      const taken = entries.filter((row) => row.refund_id !== null && row.staff_id === entry.staff_id);
      const base = -baseBack[index] - sum(taken.map((row) => toMinorUnits(row.base)));
      const amount = -Math.round(toMinorUnits(entry.amount) * part) - sum(taken.map((row) => toMinorUnits(row.amount)));
      if (!base && !amount) return;
      insertEntry({
        staff_id: entry.staff_id, bill_id: refund.bill_id, order_item_id, refund_id: refundId, business_date: refund.business_date,
        at: now(), share: entry.share, base: fromMinorUnits(base), rule_kind: entry.rule_kind, rule_value: entry.rule_value,
        amount: fromMinorUnits(amount),
      });
    });
  }
}

/** The people who did the services, weighted by what their part came to; those who sold products where there are none. */
function tipWeights(billId: number): Share[] {
  const { order_id } = getDatabase().prepare('SELECT order_id FROM bills WHERE id = ?').get(billId) as { order_id: number };
  const lines = soldLines(order_id).map((line) => ({ line, shares: itemStaff(line.order_item_id, line.item.performed_by_user_id) }))
    .filter((entry) => entry.shares.length);
  const services = lines.filter((entry) => !entry.line.products);
  const weights = new Map<string, number>();
  for (const { line, shares } of services.length ? services : lines) {
    const value = line.net + fromMinorUnits(line.covered.amount);
    for (const { staff_id, share } of shares) weights.set(staff_id, (weights.get(staff_id) ?? 0) + (value * share) / 100);
  }
  // Everything given away still leaves people to tip.
  const free = !sum([...weights.values()]);
  return [...weights].map(([staff_id, weight]) => ({ staff_id, share: free ? 1 : weight }));
}

export interface TipRow {
  paymentId: number;
  billId: number;
  method: string;
  tip: number;
  businessDate: string;
  requestId: string | null;
  /** `[{ staff_id, share }]` from a request; the shares are weights. Else split by line value. */
  shares?: unknown;
}

/** The tip entries of one payment row. A negative tip takes entries back. */
export function writeTips(row: TipRow): void {
  const db = getDatabase();
  const tip = toMinorUnits(row.tip);
  const given = row.shares === undefined || row.shares === null ? null : named(row.shares, people());
  if (!tip) return;
  let parts: { staff_id: string; amount: number }[];

  // A correction takes the entries of the row it corrects, or puts them back under the new method.
  const corrected = /^(correct|instead):(\d+)$/.exec(row.requestId ?? '');
  if (corrected) {
    const sign = corrected[1] === 'correct' ? -1 : 1;
    parts = (db.prepare('SELECT staff_id, amount FROM tip_entries WHERE payment_id = ? ORDER BY id').all(corrected[2]) as TipEntry[])
      .map((entry) => ({ staff_id: entry.staff_id, amount: sign * toMinorUnits(entry.amount) }));
  } else if (tip < 0) {
    const held = (db.prepare('SELECT staff_id, SUM(amount) AS amount FROM tip_entries WHERE bill_id = ? AND method = ? GROUP BY staff_id ORDER BY MIN(id)')
      .all(row.billId, row.method) as TipEntry[])
      .map((entry) => ({ staff_id: entry.staff_id, amount: toMinorUnits(entry.amount) })).filter((entry) => entry.amount > 0);
    const back = split(Math.max(tip, -sum(held.map((entry) => entry.amount))), held.map((entry) => entry.amount));
    parts = held.map((entry, index) => ({ staff_id: entry.staff_id, amount: back[index] }));
  } else {
    const weights = given?.length ? given : tipWeights(row.billId);
    const amounts = split(tip, weights.map((entry) => entry.share));
    parts = weights.map((entry, index) => ({ staff_id: entry.staff_id, amount: amounts[index] }));
  }

  const insert = db.prepare(`INSERT INTO tip_entries (payment_id, bill_id, staff_id, method, amount, business_date)
    VALUES (?, ?, ?, ?, ?, ?)`);
  for (const part of parts) {
    if (part.amount) insert.run(row.paymentId, row.billId, part.staff_id, row.method, fromMinorUnits(part.amount), row.businessDate);
  }
}

export function billTips(billId: unknown): BillTips {
  const db = getDatabase();
  const bill = db.prepare('SELECT id FROM bills WHERE id = ?').get(billId) as { id: number } | undefined;
  if (!bill) throw new OrderInputError('Bill not found', 404);
  const entries = db.prepare('SELECT staff_id, amount, payout_id FROM tip_entries WHERE bill_id = ? ORDER BY id').all(bill.id) as TipEntry[];
  const shares = new Map<string, number>();
  for (const entry of entries) shares.set(entry.staff_id, (shares.get(entry.staff_id) ?? 0) + toMinorUnits(entry.amount));
  const { tip } = db.prepare('SELECT COALESCE(SUM(tip), 0) AS tip FROM payments WHERE bill_id = ?').get(bill.id) as { tip: number };
  return {
    total: fromMinorUnits(toMinorUnits(tip)),
    locked: entries.some((entry) => entry.payout_id !== null),
    shares: [...shares].filter(([, amount]) => amount).map(([staff_id, amount]) => ({ staff_id, amount: fromMinorUnits(amount) })),
    people: people(),
  };
}

/** A split as the activity log keeps it: with names, not ids. */
const loggedSplit = ({ shares, people: known }: BillTips) => ({
  shares: shares.map(({ staff_id, amount }) => ({ name: known.find((person) => person.id === staff_id)?.name ?? '—', amount })),
});

/** Splits every tip of a bill anew, until any of it is paid out. */
export function splitTips(billId: unknown, userId: string, body: any): BillTips {
  return withTxn(() => {
    const db = getDatabase();
    const current = billTips(billId);
    if (current.locked) throw new OrderInputError('The tip has already been paid out', 409);
    if (!named(body?.shares, current.people).length) throw new OrderInputError('Choose who did it');
    db.prepare('DELETE FROM tip_entries WHERE bill_id = ?').run(billId);
    const rows = db.prepare('SELECT * FROM payments WHERE bill_id = ? AND tip <> 0 ORDER BY id').all(billId) as any[];
    for (const row of rows) {
      writeTips({
        paymentId: row.id, billId: row.bill_id, method: row.method, tip: row.tip, businessDate: row.business_date,
        requestId: row.client_request_id, shares: body.shares,
      });
    }
    const after = billTips(billId);
    audit({
      userId, action: 'tip.split', entity: 'bill', entityId: String(billId), amount: current.total,
      before: loggedSplit(current), after: loggedSplit(after),
    });
    return after;
  });
}
