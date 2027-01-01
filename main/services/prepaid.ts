/**
 * The prepaid ledger (docs/design/repeat-visits.md 2 to 5): one holding per package, membership or voucher, and a
 * row of `prepaid_entries` for every change. The balance is the sum of the entries; nothing else stores one.
 * Inside this file money is in whole minor units. Writers expect to run inside the caller's transaction.
 */
import { randomInt, randomUUID } from 'node:crypto';
import {
  type CheckAnswer, type HoldingEntriesAnswer, type PrepaidEntry, type PrepaidEntryReason, type PrepaidEntryView, type PrepaidHolding,
  type PrepaidKind, type PrepaidStatus, type PrepaidTerms, type RenewalsAnswer, type TaxTiming, type ValidUnit,
} from '../../shared/prepaid-types';
import { getDatabase, now, onDatabaseReplaced, withTxn } from '../db';
import { audit } from './audit';
import { reverseCovered, split } from './commission';
import { lineMoney } from './line-money';
import { fromMinorUnits as money, OrderInputError, toMinorUnits as units } from './order-totals';
import { prepaidSettings } from './prepaid-plans';
import { createRefund, refundSum } from './refunds';
import { storeContext } from './store-context';

export interface HoldingRow {
  id: string;
  kind: PrepaidKind;
  plan_id: string | null;
  code: string | null;
  customer_id: string | null;
  buyer_customer_id: string | null;
  receiver_name: string | null;
  name: string;
  terms: string;
  price: number;
  tax_at: TaxTiming;
  status: PrepaidStatus;
  starts_on: string | null;
  ends_on: string | null;
  sale_order_item_id: number | null;
  sale_bill_id: number | null;
  replaced_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

/** `prepaid.terms`: what was sold, with the list price of a session of each group and how long it lasts. */
export interface StoredTerms extends PrepaidTerms {
  prices: number[];
  valid_count: number | null;
  valid_unit: ValidUnit | null;
}

const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);
const invalid = (message: string): never => { throw new OrderInputError(message); };
const refuse = (message: string, code: string, status = 409, details: object = {}): never => {
  throw new OrderInputError(message, status, { code, ...details });
};

export const termsOf = (row: HoldingRow): StoredTerms => JSON.parse(row.terms);

export function findHolding(id: unknown): HoldingRow | undefined {
  return getDatabase().prepare('SELECT * FROM prepaid WHERE id = ?').get(String(id ?? '')) as HoldingRow | undefined;
}

export function holding(id: unknown): HoldingRow {
  return findHolding(id) ?? refuse('Not found', 'not_active', 404);
}

/** A lost voucher lives on under its new code. */
export function current(id: string): HoldingRow {
  let row = holding(id);
  while (row.replaced_by) row = holding(row.replaced_by);
  return row;
}

export const isExpired = (row: Pick<HoldingRow, 'ends_on'>): boolean => !!row.ends_on && row.ends_on < storeContext().today;

export interface Amounts { sessions: number; amount: number; base: number }

interface NewEntry extends Partial<Amounts> {
  prepaidId: string;
  group?: number | null;
  reason: PrepaidEntryReason;
  billId?: number | null;
  orderItemId?: number | null;
  refundId?: number | null;
  userId?: string | null;
  note?: string | null;
  requestId?: string | null;
  date?: string;
}

/** The only place an entry is made. It moves the holding's version on, so that an edit of what was there before is refused. */
export function addEntry(entry: NewEntry): void {
  const db = getDatabase();
  db.prepare(`INSERT INTO prepaid_entries
      (prepaid_id, group_index, sessions, amount, base, reason, bill_id, order_item_id, refund_id, business_date, at, created_by, note, client_request_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    entry.prepaidId, entry.group ?? null, entry.sessions ?? 0, money(entry.amount ?? 0), money(entry.base ?? 0), entry.reason,
    entry.billId ?? null, entry.orderItemId ?? null, entry.refundId ?? null, entry.date ?? storeContext().today, now(),
    entry.userId ?? null, entry.note ?? null, entry.requestId ?? null,
  );
  touch(entry.prepaidId);
}

const touch = (id: string) => getDatabase().prepare('UPDATE prepaid SET version = version + 1, updated_at = ? WHERE id = ?').run(now(), id);

const hasRequest = (id: string): boolean => !!getDatabase().prepare('SELECT 1 FROM prepaid_entries WHERE client_request_id = ?').get(id);

const inUnits = (row: { sessions: number; amount: number; base: number }): Amounts =>
  ({ sessions: row.sessions, amount: units(row.amount), base: units(row.base) });

/** The sum of the entries of a holding, or of one of its groups. */
export function balance(id: string, group?: number | null): Amounts {
  const only = group === undefined ? '' : ' AND group_index IS ?';
  return inUnits(getDatabase().prepare(`SELECT COALESCE(SUM(sessions), 0) AS sessions, COALESCE(SUM(amount), 0) AS amount,
    COALESCE(SUM(base), 0) AS base FROM prepaid_entries WHERE prepaid_id = ?${only}`)
    .get(id, ...(group === undefined ? [] : [group])) as Amounts);
}

/** Sessions of a group that can still be used. An unpaid sale has no entry yet, so its terms stand in for it. */
export function sessionsLeft(row: HoldingRow, group: number): number {
  return balance(row.id, group).sessions + (row.status === 'pending' ? termsOf(row).groups[group]?.sessions ?? 0 : 0);
}

/** `part` of `whole` of what is left, in whole minor units; the last takes the rest. */
const portion = (left: Amounts, part: number, whole: number): { amount: number; base: number } => (part >= whole
  ? { amount: left.amount, base: left.base }
  : { amount: Math.round((left.amount * part) / whole), base: Math.round((left.base * part) / whole) });

/** What `quantity` sessions of a group are worth now: 0 until the holding is paid for. */
export function sessionValue(row: HoldingRow, group: number, quantity: number): { amount: number; base: number } {
  const left = balance(row.id, group);
  return row.status === 'pending' ? { amount: 0, base: 0 } : portion(left, quantity, left.sessions);
}

export interface ItemUse extends Amounts { prepaidId: string; group: number | null }

/** What a ticket line holds of each holding, as positive figures; what was given back is taken off. */
export function itemUse(itemId: number): ItemUse[] {
  const rows = getDatabase().prepare(`SELECT prepaid_id, group_index, SUM(sessions) AS sessions, SUM(amount) AS amount, SUM(base) AS base
    FROM prepaid_entries WHERE order_item_id = ? AND reason IN ('used', 'give_back') GROUP BY prepaid_id, group_index ORDER BY MIN(id)`)
    .all(itemId) as (Amounts & { prepaid_id: string; group_index: number | null })[];
  const net = new Map<string, ItemUse>();
  for (const row of rows) {
    const id = current(row.prepaid_id).id;
    const key = `${id}|${row.group_index}`;
    const use = net.get(key) ?? { prepaidId: id, group: row.group_index, sessions: 0, amount: 0, base: 0 };
    const add = inUnits(row);
    net.set(key, { ...use, sessions: use.sessions - add.sessions, amount: use.amount - add.amount, base: use.base - add.base });
  }
  return [...net.values()].filter((use) => use.sessions || use.amount);
}

interface GiveBack {
  userId?: string | null;
  /** Set after payment; a hold on an unpaid ticket has none. */
  billId?: number | null;
  refundId?: number | null;
  note?: string | null;
  requestId?: string | null;
  /** Only of this holding. */
  prepaidId?: string;
}

/** Puts back what a line holds. Returns what came back. */
export function giveBackItem(itemId: number, options: GiveBack): ItemUse[] {
  const uses = itemUse(itemId).filter((use) => !options.prepaidId || use.prepaidId === options.prepaidId);
  uses.forEach((use, index) => {
    addEntry({
      prepaidId: use.prepaidId, group: use.group, sessions: use.sessions, amount: use.amount, base: use.base, reason: 'give_back',
      orderItemId: itemId, billId: options.billId, refundId: options.refundId, userId: options.userId, note: options.note,
      requestId: options.requestId ? `${options.requestId}:${index}` : null,
    });
    reopen(use.prepaidId);
  });
  return uses;
}

/** What the client gets back is theirs, even if the holding was closed in the meantime. */
const reopen = (id: string) => getDatabase().prepare("UPDATE prepaid SET status = 'active' WHERE id = ? AND status = 'cancelled'").run(id);

/** Used on a ticket that is not paid yet. */
export function isHeld(id: string): boolean {
  return !!getDatabase().prepare(`SELECT 1 FROM prepaid_entries e JOIN order_items i ON i.id = e.order_item_id
    JOIN orders o ON o.id = i.order_id
    WHERE e.prepaid_id = ? AND e.reason IN ('used', 'give_back') AND o.status <> 'cancelled'
      AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.order_id = o.id AND b.payment_status = 'paid')
    GROUP BY e.order_item_id HAVING SUM(e.sessions) <> 0 OR ABS(SUM(e.amount)) > 0.0001`).get(id);
}

const refuseHeld = (id: string) => {
  if (isHeld(id)) refuse('This is on a ticket that is not paid yet. Take it off that ticket first.', 'in_use');
};

// ── Activation ──────────────────────────────────────────────────────────────

const addDays = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/** The last usable day of something that starts on `start`. */
export function lastDay(start: string, count: number | null, unit: ValidUnit | null): string | null {
  if (!count || !unit) return null;
  if (unit === 'day') return addDays(start, count - 1);
  const [y, m, d] = start.split('-').map(Number);
  const days = new Date(Date.UTC(y, m - 1 + count + 1, 0)).getUTCDate();
  const same = new Date(Date.UTC(y, m - 1 + count, Math.min(d, days))).toISOString().slice(0, 10);
  // The day before the same date that many months on; where that month has no such date, its last day.
  return d > days ? same : addDays(same, -1);
}

/** The last day of the membership of a plan that a client has now, which a renewal follows. */
export function membershipEnd(planId: string | null, customerId: string | null): string | null {
  return (getDatabase().prepare(`SELECT MAX(ends_on) AS last FROM prepaid
    WHERE kind = 'membership' AND plan_id = ? AND customer_id = ? AND status = 'active'`).get(planId, customerId) as { last: string | null }).last;
}

/** What each group's sessions would cost at list price. */
const listValues = (terms: StoredTerms) => terms.groups.map((group, index) => group.sessions * units(terms.prices[index]));

/**
 * What of the price of a sale line is held for the client. A membership's sessions are never worth more than their
 * list price; the rest of the fee is the membership itself, earned on the day it is paid.
 */
export const heldValue = (row: Pick<HoldingRow, 'kind' | 'terms'>, net: number): number =>
  (row.kind === 'membership' ? Math.min(net, sum(listValues(JSON.parse(row.terms)))) : net);

/** Writes what was bought, now that it is paid for. */
function activate(row: HoldingRow, bill: { id: number; customer_id: string | null }, line: { net: number; base: number }): void {
  const db = getDatabase();
  const { today } = storeContext();
  const terms = termsOf(row);
  const customerId = row.kind === 'voucher' ? row.customer_id : bill.customer_id ?? row.customer_id;

  // A renewal starts the day after the old one ends.
  const prior = row.kind === 'membership' ? membershipEnd(row.plan_id, customerId) : null;
  const startsOn = prior && prior >= today ? addDays(prior, 1) : today;
  db.prepare(`UPDATE prepaid SET status = 'active', starts_on = ?, ends_on = ?, sale_bill_id = ?, customer_id = ?, updated_at = ? WHERE id = ?`)
    .run(startsOn, lastDay(startsOn, terms.valid_count, terms.valid_unit), bill.id, customerId, now(), row.id);

  const sold = { prepaidId: row.id, reason: 'sold' as const, billId: bill.id, userId: row.created_by };
  const net = units(line.net);
  const base = units(line.base);
  if (row.kind === 'voucher') {
    const amount = units(row.price);
    // Untaxed until it is used, its value carries no tax.
    addEntry({ ...sold, amount, base: row.tax_at === 'use' || !net ? amount : Math.round((amount * base) / net) });
    return;
  }
  const list = listValues(terms);
  // Without prices, by sessions.
  const weights = sum(list) ? list : terms.groups.map((group) => group.sessions);
  const value = heldValue(row, net);
  const amounts = split(value, weights);
  const bases = split(net ? Math.round((base * value) / net) : 0, amounts);
  terms.groups.forEach((group, index) => addEntry({ ...sold, group: index, sessions: group.sessions, amount: amounts[index], base: bases[index] }));
}

/** A session used on the ticket that sold it gets its value now. */
function valueSameDay(row: HoldingRow, orderId: number): void {
  const db = getDatabase();
  for (const index of termsOf(row).groups.keys()) {
    const uses = (db.prepare(`SELECT MAX(e.id) AS entry, -SUM(e.sessions) AS sessions FROM prepaid_entries e
      JOIN order_items i ON i.id = e.order_item_id
      WHERE e.prepaid_id = ? AND e.group_index = ? AND i.order_id = ? AND e.reason IN ('used', 'give_back')
      GROUP BY e.order_item_id HAVING -SUM(e.sessions) > 0 ORDER BY MIN(e.id)`).all(row.id, index, orderId) as { entry: number; sessions: number }[]);
    let left = balance(row.id, index);
    // The holds are already off the sessions.
    left = { ...left, sessions: left.sessions + sum(uses.map((use) => use.sessions)) };
    for (const use of uses) {
      const value = portion(left, use.sessions, left.sessions);
      db.prepare("UPDATE prepaid_entries SET amount = ?, base = ? WHERE id = ? AND reason = 'used'")
        .run(-money(value.amount), -money(value.base), use.entry);
      left = { sessions: left.sessions - use.sessions, amount: left.amount - value.amount, base: left.base - value.base };
    }
  }
}

/** A bill has been paid: what it sold starts, and what it used is dated to today. */
export function prepaidPaid(billId: number): void {
  const db = getDatabase();
  const bill = db.prepare('SELECT id, order_id, customer_id FROM bills WHERE id = ?').get(billId) as
    { id: number; order_id: number; customer_id: string | null };
  const sales = db.prepare(`SELECT p.* FROM prepaid p JOIN order_items i ON i.id = p.sale_order_item_id
    WHERE i.order_id = ? AND i.status <> 'cancelled' AND p.status = 'pending' ORDER BY i.id`).all(bill.order_id) as HoldingRow[];
  if (sales.length) {
    const lines = new Map(lineMoney(bill.order_id).map((line) => [line.order_item_id, line]));
    for (const row of sales) {
      activate(row, bill, lines.get(row.sale_order_item_id!)!);
      valueSameDay(holding(row.id), bill.order_id);
    }
  }
  const { today } = storeContext();
  // Only the uses that still stand: one that was taken off again, and its give back, never belong to a bill.
  db.prepare(`UPDATE prepaid_entries SET bill_id = ?, business_date = ? WHERE reason = 'used' AND bill_id IS NULL
    AND order_item_id IN (SELECT id FROM order_items WHERE order_id = ?)
    AND id > COALESCE((SELECT MAX(g.id) FROM prepaid_entries g
      WHERE g.order_item_id = prepaid_entries.order_item_id AND g.reason = 'give_back'), 0)`).run(bill.id, today, bill.order_id);
  db.prepare(`UPDATE prepaid_entries SET business_date = ? WHERE bill_id = ? AND order_item_id IS NULL AND reason IN ('used', 'give_back')`)
    .run(today, bill.id);
}

// ── Voucher codes and payment ───────────────────────────────────────────────

/** No 0, O, 1 or I. */
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function newCode(): string {
  const taken = getDatabase().prepare('SELECT 1 FROM prepaid WHERE code = ?');
  for (;;) {
    const code = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    if (!taken.get(code)) return code;
  }
}

const plainCode = (value: unknown) => (typeof value === 'string' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');
const shownCode = (code: string, full: boolean) => (full ? code.match(/.{1,4}/g)!.join('-') : `••••-••••-${code.slice(-4)}`);

const MAX_WRONG = 5;
const WINDOW_MS = 15 * 60_000;
/** Times of wrong codes per person. */
const wrong = new Map<string, number[]>();
onDatabaseReplaced(() => wrong.clear());

/** As for PINs: the fifth wrong code within 15 minutes blocks that person for 15 minutes. Forgotten at a restart. */
export function voucherByCode(userId: string, code: unknown): HoldingRow {
  const recent = (wrong.get(userId) ?? []).filter((at) => Date.now() - at < WINDOW_MS);
  const blocked = () => new OrderInputError('Too many wrong codes. Try again in 15 minutes.', 429, { code: 'unknown_code' });
  if (recent.length >= MAX_WRONG) throw blocked();
  const row = getDatabase().prepare("SELECT * FROM prepaid WHERE kind = 'voucher' AND code = ?").get(plainCode(code)) as HoldingRow | undefined;
  if (row) return row;
  const last = recent.length + 1 >= MAX_WRONG;
  wrong.set(userId, last ? Array(MAX_WRONG).fill(Date.now()) : [...recent, Date.now()]);
  if (last) throw blocked();
  return refuse('No voucher has this code', 'unknown_code', 404);
}

/** What the voucher can still pay. Refused when it can pay nothing. */
export function spendable(row: HoldingRow): number {
  if (row.status === 'replaced') refuse('This code was replaced by a new one', 'replaced');
  if (row.status !== 'active') refuse('This voucher is not active', 'not_active');
  if (isExpired(row)) refuse('This voucher has expired', 'expired');
  const { amount } = balance(row.id);
  if (amount <= 0) refuse('Nothing is left on this voucher', 'not_enough', 409, { balance: 0 });
  return amount;
}

/** The value without tax of `amount` taken from the voucher. */
export function voucherBase(row: HoldingRow, amount: number): number {
  const left = balance(row.id);
  return left.amount ? portion(left, amount, left.amount).base : amount;
}

/** What each voucher has still paid of a bill by payment, oldest payment first. */
function paidByVouchers(billId: number): { row: HoldingRow; amount: number; base: number }[] {
  const entries = getDatabase().prepare(`SELECT e.prepaid_id, e.amount, e.base FROM prepaid_entries e JOIN prepaid p ON p.id = e.prepaid_id
    WHERE e.bill_id = ? AND e.order_item_id IS NULL AND e.reason IN ('used', 'give_back') AND p.kind = 'voucher' ORDER BY e.id`)
    .all(billId) as { prepaid_id: string; amount: number; base: number }[];
  const paid = new Map<string, { row: HoldingRow; amount: number; base: number }>();
  for (const entry of entries) {
    const row = current(entry.prepaid_id);
    const so = paid.get(row.id) ?? { row, amount: 0, base: 0 };
    paid.set(row.id, { row, amount: so.amount - units(entry.amount), base: so.base - units(entry.base) });
  }
  return [...paid.values()].filter((one) => one.amount > 0);
}

/** Puts `amount` paid by voucher on a bill back on the vouchers that paid it. */
export function returnToVouchers(billId: number, userId: string, amount: number, refundId: number): void {
  let left = amount;
  for (const paid of paidByVouchers(billId)) {
    const back = Math.min(left, paid.amount);
    if (!back) continue;
    const value = portion({ sessions: 0, amount: paid.amount, base: paid.base }, back, paid.amount);
    addEntry({ prepaidId: paid.row.id, reason: 'give_back', amount: back, base: value.base, billId, refundId, userId });
    reopen(paid.row.id);
    left -= back;
  }
}

/** A voucher payment was a mistake: what that row took goes back to its voucher. */
export function undoVoucherPayment(paymentId: number, userId: string, note: string): void {
  const entry = getDatabase().prepare('SELECT prepaid_id, amount, base, bill_id, business_date FROM prepaid_entries WHERE client_request_id = ?')
    .get(`payment:${paymentId}`) as { prepaid_id: string; amount: number; base: number; bill_id: number; business_date: string } | undefined;
  if (!entry) throw new OrderInputError('This payment cannot be corrected');
  const row = current(entry.prepaid_id);
  const amount = -units(entry.amount);
  if ((paidByVouchers(entry.bill_id).find((paid) => paid.row.id === row.id)?.amount ?? 0) < amount) {
    throw new OrderInputError('This payment has been refunded', 409);
  }
  addEntry({
    prepaidId: row.id, reason: 'give_back', amount, base: -units(entry.base), billId: entry.bill_id, userId, note, date: entry.business_date,
  });
  reopen(row.id);
}

// ── Reading ─────────────────────────────────────────────────────────────────

const clientName = (id: string | null): string | null => (id
  ? (getDatabase().prepare('SELECT name FROM customers WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? null : null);

/** `full` shows the whole code of a voucher: only to those who may change it. */
export function holdingView(row: HoldingRow, full: boolean): PrepaidHolding {
  const terms = termsOf(row);
  const groups = terms.groups.map((group, index) => ({
    index, service_ids: group.service_ids, service_names: group.service_names, sessions_sold: group.sessions,
    sessions_left: sessionsLeft(row, index), value_left: money(balance(row.id, index).amount),
  }));
  const people = getDatabase().prepare(`SELECT pp.customer_id, c.name FROM prepaid_people pp JOIN customers c ON c.id = pp.customer_id
    WHERE pp.prepaid_id = ? ORDER BY c.name`).all(row.id) as { customer_id: string; name: string }[];
  const { terms: _terms, code, price, created_by: _by, updated_at: _at, ...rest } = row;
  return {
    ...rest, price, code: code ? shownCode(code, full) : null,
    customer_name: clientName(row.customer_id), buyer_name: clientName(row.buyer_customer_id), expired: isExpired(row),
    balance: { sessions: sum(groups.map((group) => group.sessions_left)), amount: money(balance(row.id).amount) },
    groups, services_percent: terms.services_percent, products_percent: terms.products_percent, people,
  };
}

export interface HoldingFilter { kind?: unknown; customer_id?: unknown; q?: unknown }

export function listHoldings(filter: HoldingFilter, full: boolean): PrepaidHolding[] {
  const parts: string[] = [];
  const values: string[] = [];
  const add = (part: string, ...given: string[]) => { parts.push(part); values.push(...given); };
  if (typeof filter.kind === 'string' && filter.kind) add('p.kind = ?', filter.kind);
  if (typeof filter.customer_id === 'string' && filter.customer_id) {
    const id = filter.customer_id;
    add('(p.customer_id = ? OR p.buyer_customer_id = ? OR p.id IN (SELECT prepaid_id FROM prepaid_people WHERE customer_id = ?))', id, id, id);
  }
  const q = typeof filter.q === 'string' ? filter.q.trim() : '';
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const code = plainCode(q);
    // Without the right to see codes, only by the last four: the list must not answer guesses.
    const byCode = code.length === 4 ? 'substr(p.code, -4) = ?' : full && code.length === 12 ? 'p.code = ?' : '';
    const columns = ['c.name', 'c.phone', 'b.name', 'b.phone', 'p.receiver_name', 'p.name'];
    add(`(${[...columns.map((column) => `${column} LIKE ? ESCAPE '\\'`), ...(byCode ? [byCode] : [])].join(' OR ')})`,
      ...columns.map(() => like), ...(byCode ? [code] : []));
  }
  const rows = getDatabase().prepare(`SELECT p.* FROM prepaid p LEFT JOIN customers c ON c.id = p.customer_id
    LEFT JOIN customers b ON b.id = p.buyer_customer_id ${parts.length ? `WHERE ${parts.join(' AND ')}` : ''}
    ORDER BY p.created_at DESC, p.rowid DESC LIMIT 200`).all(...values) as HoldingRow[];
  return rows.map((row) => holdingView(row, full));
}

export function renewals(full: boolean): RenewalsAnswer {
  const { today } = storeContext();
  const until = addDays(today, prepaidSettings().renewal_reminder_days);
  // A client who has renewed already is not asked again.
  const rows = getDatabase().prepare(`SELECT p.*, c.phone FROM prepaid p LEFT JOIN customers c ON c.id = p.customer_id
    WHERE p.kind = 'membership' AND p.status = 'active' AND p.ends_on BETWEEN ? AND ? AND c.erased_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM prepaid n WHERE n.kind = 'membership' AND n.status = 'active' AND n.plan_id = p.plan_id
        AND n.customer_id = p.customer_id AND n.ends_on > p.ends_on)
    ORDER BY p.ends_on, p.rowid`).all(addDays(today, -30), until) as (HoldingRow & { phone: string | null })[];
  const list = rows.map(({ phone, ...row }) => ({ ...holdingView(row, full), phone }));
  return { ending: list.filter((row) => !row.expired), ended: list.filter((row) => row.expired) };
}

export function holdingEntries(id: unknown, full: boolean): HoldingEntriesAnswer {
  const row = holding(id);
  const entries = getDatabase().prepare(`SELECT e.*, u.name AS created_by_name, b.bill_number, i.product_name AS service_name,
      r.total AS refund_total FROM prepaid_entries e LEFT JOIN users u ON u.id = e.created_by LEFT JOIN bills b ON b.id = e.bill_id
    LEFT JOIN order_items i ON i.id = e.order_item_id LEFT JOIN refunds r ON r.id = e.refund_id
    WHERE e.prepaid_id = ? ORDER BY e.id`)
    .all(row.id) as PrepaidEntryView[];
  return { holding: holdingView(row, full), entries };
}

// ── Actions ─────────────────────────────────────────────────────────────────

function reasonOf(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim().slice(0, 200) : '';
  return reason || invalid('A reason is required');
}

function requestOf(value: unknown): string {
  return typeof value === 'string' && /^[\w-]{1,64}$/.test(value) ? value : invalid('Invalid request id');
}

/** The holding as the person saw it: an older version gets 409 with the one there is now. */
function fresh(id: unknown, version: unknown, full: boolean): HoldingRow {
  const row = holding(id);
  if (row.version !== version) refuse('This changed in the meantime', 'stale', 409, { current: holdingView(row, full) });
  return row;
}

const requireActive = (row: HoldingRow) => {
  if (row.status !== 'active') refuse('This is not active', 'not_active');
};

const answerOf = (id: string, full: boolean) => ({ holding: holdingView(holding(id), full) });

export function extend(userId: string, id: unknown, body: any, full: boolean) {
  const reason = reasonOf(body?.reason);
  const endsOn: unknown = body?.ends_on;
  const valid = endsOn === null || (typeof endsOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(endsOn)
    && new Date(`${endsOn}T00:00:00Z`).toJSON()?.startsWith(endsOn) && endsOn >= storeContext().today);
  if (!valid) invalid('Choose a date from today on');
  return withTxn(() => {
    const row = fresh(id, body?.version, full);
    requireActive(row);
    getDatabase().prepare('UPDATE prepaid SET ends_on = ? WHERE id = ?').run(endsOn, row.id);
    touch(row.id);
    audit({ userId, action: 'prepaid.extended', entity: 'prepaid', entityId: row.id, reason, before: { ends_on: row.ends_on }, after: { ends_on: endsOn } });
    return answerOf(row.id, full);
  });
}

/** What is left, group by group; vouchers have the one without a group. */
function remaining(row: HoldingRow): (Amounts & { group: number | null })[] {
  const groups = row.kind === 'voucher' ? [null] : [...termsOf(row).groups.keys()];
  return groups.map((group) => ({ group, ...balance(row.id, group) })).filter((left) => left.sessions || left.amount);
}

export function cancelHolding(userId: string, id: unknown, body: any, full: boolean) {
  const reason = reasonOf(body?.reason);
  return withTxn(() => {
    const row = fresh(id, body?.version, full);
    requireActive(row);
    refuseHeld(row.id);
    const left = remaining(row);
    for (const part of left) {
      addEntry({ prepaidId: row.id, group: part.group, sessions: -part.sessions, amount: -part.amount, base: -part.base, reason: 'cancel', userId, note: reason });
    }
    getDatabase().prepare("UPDATE prepaid SET status = 'cancelled' WHERE id = ?").run(row.id);
    touch(row.id);
    audit({ userId, action: 'prepaid.cancelled', entity: 'prepaid', entityId: row.id, amount: money(sum(left.map((part) => part.amount))), reason });
    return answerOf(row.id, full);
  });
}

export function reissue(userId: string, id: unknown, body: any, full: boolean) {
  const reason = reasonOf(body?.reason);
  return withTxn(() => {
    const db = getDatabase();
    const row = fresh(id, body?.version, full);
    if (row.kind !== 'voucher') invalid('Only a voucher gets a new code');
    requireActive(row);
    const left = balance(row.id);
    const next: HoldingRow = { ...row, id: randomUUID(), code: newCode(), created_by: userId, created_at: now(), updated_at: now(), version: 1 };
    const columns = Object.keys(next);
    db.prepare(`INSERT INTO prepaid (${columns.join()}) VALUES (${columns.map((column) => `@${column}`).join()})`).run(next);
    db.prepare("UPDATE prepaid SET status = 'replaced', replaced_by = ? WHERE id = ?").run(next.id, row.id);
    const moved = { reason: 'transfer' as const, userId, note: reason };
    addEntry({ ...moved, prepaidId: row.id, amount: -left.amount, base: -left.base });
    addEntry({ ...moved, prepaidId: next.id, amount: left.amount, base: left.base });
    audit({ userId, action: 'prepaid.reissued', entity: 'prepaid', entityId: row.id, amount: money(left.amount), reason });
    return answerOf(next.id, full);
  });
}

export function adjust(userId: string, id: unknown, body: any, full: boolean) {
  const reason = reasonOf(body?.reason);
  const requestId = `adjust:${requestOf(body?.client_request_id)}`;
  return withTxn(() => {
    const sent = getDatabase().prepare('SELECT prepaid_id FROM prepaid_entries WHERE client_request_id = ?').get(requestId) as
      { prepaid_id: string } | undefined;
    if (sent) {
      if (sent.prepaid_id !== String(id)) throw new OrderInputError('This request id was already used', 409);
      return answerOf(sent.prepaid_id, full);
    }
    const row = fresh(id, body?.version, full);
    requireActive(row);
    const entry: NewEntry = { prepaidId: row.id, reason: 'adjust', userId, note: reason, requestId };
    if (row.kind === 'voucher') {
      const amount = typeof body.amount === 'number' && Number.isFinite(body.amount) ? units(body.amount) : 0;
      if (!amount) invalid('Enter an amount');
      const left = balance(row.id);
      if (left.amount + amount < 0) refuse('That is more than what is left', 'not_enough');
      const base = left.amount ? Math.round((left.base * amount) / left.amount) : amount;
      addEntry({ ...entry, amount, base });
      audit({ userId, action: 'prepaid.adjusted', entity: 'prepaid', entityId: row.id, amount: money(amount), reason });
    } else {
      const { group, sessions } = body;
      if (!Number.isInteger(group) || !termsOf(row).groups[group]) invalid('Choose which sessions');
      if (!Number.isInteger(sessions) || !sessions || Math.abs(sessions) > 1000) invalid('Enter a number of sessions');
      const left = balance(row.id, group);
      if (left.sessions + sessions < 0) refuse('That is more than what is left', 'not_enough');
      // Sessions added by hand were not paid for; those taken away take their value with them.
      const value = sessions < 0 ? portion(left, -sessions, left.sessions) : { amount: 0, base: 0 };
      addEntry({ ...entry, group, sessions, amount: -value.amount, base: -value.base });
      audit({
        userId, action: 'prepaid.adjusted', entity: 'prepaid', entityId: row.id, amount: money(value.amount), reason,
        before: { sessions: left.sessions }, after: { sessions: left.sessions + sessions },
      });
    }
    return answerOf(row.id, full);
  });
}

/** After payment: what a line used comes back. The bill stays as it is. */
export function giveBack(userId: string, id: unknown, body: any, full: boolean) {
  const reason = reasonOf(body?.reason);
  const requestId = `give:${requestOf(body?.client_request_id)}`;
  return withTxn(() => {
    const db = getDatabase();
    if (hasRequest(`${requestId}:0`)) return answerOf(holding(id).id, full);
    const row = fresh(id, body?.version, full);
    const item = db.prepare(`SELECT i.id, i.prepaid_group, b.id AS bill_id FROM order_items i
      LEFT JOIN bills b ON b.order_id = i.order_id AND b.payment_status = 'paid' WHERE i.id = ?`).get(body.order_item_id) as
      { id: number; prepaid_group: number | null; bill_id: number | null } | undefined;
    const uses = item ? itemUse(item.id).filter((use) => use.prepaidId === row.id) : [];
    if (!item || !uses.length) invalid('Nothing of this was used on that line');
    if (!item!.bill_id) refuse('Take it off the ticket instead', 'in_use');
    // Tax was charged on it with the bill, so it goes back with a credit note.
    if (item!.prepaid_group !== null && row.tax_at === 'use' && uses.some((use) => use.amount > 0)) {
      refuse('Refund this line on the bill. The session comes back with it.', 'in_use');
    }
    reverseCovered(item!.bill_id!, item!.id, sum(uses.map((use) => use.base)));
    giveBackItem(item!.id, { userId, billId: item!.bill_id, note: reason, requestId, prepaidId: row.id });
    audit({
      userId, action: 'prepaid.given_back', entity: 'prepaid', entityId: row.id, amount: money(sum(uses.map((use) => use.amount))), reason,
      after: { sessions: sum(uses.map((use) => use.sessions)) },
    });
    return answerOf(row.id, full);
  });
}

export function setPeople(id: unknown, body: any, full: boolean) {
  const ids: unknown = body?.customer_ids;
  if (!Array.isArray(ids) || ids.length > 20) invalid('Choose the clients');
  return withTxn(() => {
    const row = fresh(id, body?.version, full);
    if (row.kind === 'voucher') invalid('Whoever has the code may spend a voucher');
    if (row.status !== 'active' && row.status !== 'pending') refuse('This is not active', 'not_active');
    writePeople(row.id, ids as unknown[]);
    touch(row.id);
    return answerOf(row.id, full);
  });
}

export function writePeople(id: string, ids: unknown[]): void {
  const db = getDatabase();
  const known = db.prepare('SELECT 1 FROM customers WHERE id = ? AND erased_at IS NULL');
  if (ids.some((customer) => typeof customer !== 'string' || !known.get(customer))) invalid('Client not found');
  db.prepare('DELETE FROM prepaid_people WHERE prepaid_id = ?').run(id);
  const insert = db.prepare('INSERT INTO prepaid_people (prepaid_id, customer_id) VALUES (?, ?)');
  for (const customer of new Set(ids)) insert.run(id, customer);
}

/** Money back for what is unused: a credit note on the sale bill, and the holding closes. */
export function refundUnused(userId: string, id: unknown, body: any, full: boolean) {
  const requestId = requestOf(body?.client_request_id);
  return withTxn(() => {
    const db = getDatabase();
    const sent = db.prepare(`SELECT r.id FROM refunds r JOIN prepaid_entries e ON e.refund_id = r.id
      WHERE r.client_request_id = ? AND e.prepaid_id = ?`).get(requestId, String(id)) as { id: number } | undefined;
    const fromRefund = (refundBody: object) => createRefund(userId, { ...refundBody, client_request_id: requestId }, { prepaid: true }).refund;
    if (sent) {
      const { bill_id } = db.prepare('SELECT bill_id FROM refunds WHERE id = ?').get(sent.id) as { bill_id: number };
      return { ...answerOf(holding(id).id, full), refund: fromRefund({ bill_id, reason: body.reason, note: body.note }) };
    }
    const row = fresh(id, body?.version, full);
    requireActive(row);
    refuseHeld(row.id);
    const left = remaining(row);
    const unused = sum(left.map((part) => part.amount));
    const fee = typeof body.fee === 'number' && body.fee >= 0 ? units(body.fee) : invalid('The fee must be zero or more');
    if (fee > unused) invalid('The fee is more than what is unused');
    const back: { amount?: unknown }[] = Array.isArray(body.back) ? body.back : [];
    const given = sum(back.map((part) => units(Number(part?.amount) || 0)));
    // Only the owner may give back more than a membership's unused sessions are worth.
    const { role } = db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as { role: string };
    const amount = row.kind === 'membership' && role === 'owner' && given > unused - fee ? given : unused - fee;
    const due = amount > 0 ? refundSum(row.sale_bill_id!, row.sale_order_item_id!, amount) : 0;
    if (due <= 0) invalid('There is nothing to refund');
    if (given !== due) {
      throw new OrderInputError('The money back must add up to the refund', 400, { refund: money(due) });
    }
    const refund = fromRefund({
      bill_id: row.sale_bill_id, lines: [{ order_item_id: row.sale_order_item_id, quantity: 0, amount: money(amount) }],
      back: body.back, reason: body.reason, note: body.note, approval: body.approval,
    });

    const refunded = Math.min(due, unused);
    const parts = split(refunded, left.map((part) => part.amount));
    left.forEach((part, index) => {
      const value = portion(part, parts[index], part.amount);
      const entry = { prepaidId: row.id, group: part.group, billId: row.sale_bill_id, refundId: refund.id, userId };
      addEntry({ ...entry, reason: 'refund', amount: -value.amount, base: -value.base });
      addEntry({ ...entry, reason: 'cancel', sessions: -part.sessions, amount: value.amount - part.amount, base: value.base - part.base });
    });
    // Nothing left to name the holding by: a membership of percent off only.
    if (!left.length) addEntry({ prepaidId: row.id, reason: 'refund', billId: row.sale_bill_id, refundId: refund.id, userId });
    db.prepare("UPDATE prepaid SET status = 'cancelled' WHERE id = ?").run(row.id);
    audit({ userId, action: 'prepaid.refunded', entity: 'prepaid', entityId: row.id, amount: money(due), reason: body.note || body.reason });
    return { ...answerOf(row.id, full), refund };
  });
}

/** Re-adds the entries and reports any use that should not be there. */
export function check(userId: string, id: unknown, full: boolean): CheckAnswer {
  return withTxn(() => {
    const db = getDatabase();
    const answer = holdingEntries(id, full);
    const row = holding(id);
    const problems: CheckAnswer['problems'] = [];
    const running = new Map<number | null, { sessions: number; amount: number }>();
    // A session used on the day of the sale is written before the sale is, so the sale is counted first.
    const soldFirst = [...answer.entries].sort((a, b) => Number(b.reason === 'sold') - Number(a.reason === 'sold'));
    for (const entry of soldFirst as PrepaidEntry[]) {
      const so = running.get(entry.group_index) ?? {
        // A sale not paid for, or cancelled before it was, has no `sold` entry to start from.
        sessions: entry.group_index !== null && soldFirst[0].reason !== 'sold' ? termsOf(row).groups[entry.group_index].sessions : 0, amount: 0,
      };
      const next = { sessions: so.sessions + entry.sessions, amount: so.amount + units(entry.amount) };
      running.set(entry.group_index, next);
      if (next.sessions < 0 || next.amount < 0) problems.push({ problem: 'below_zero', entry_id: entry.id, order_item_id: entry.order_item_id });
    }
    const cancelled = db.prepare(`SELECT i.id FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE i.id = ? AND (i.status = 'cancelled' OR o.status = 'cancelled')`);
    for (const itemId of new Set((answer.entries as PrepaidEntry[]).flatMap((entry) => entry.order_item_id ?? []))) {
      if (!cancelled.get(itemId) || !itemUse(itemId).some((use) => use.prepaidId === row.id)) continue;
      const used = (answer.entries as PrepaidEntry[]).find((entry) => entry.order_item_id === itemId && entry.reason === 'used')!;
      problems.push({ problem: 'cancelled_item', entry_id: used.id, order_item_id: itemId });
    }
    audit({ userId, action: 'prepaid.checked', entity: 'prepaid', entityId: row.id, amount: money(balance(row.id).amount) });
    return { ...answer, problems };
  });
}
