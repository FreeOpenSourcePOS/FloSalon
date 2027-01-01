/** The cash drawer (docs/design/money.md 3). */
import type { CurrentDay, DayMethod, DayReport, PastDay, PastDayView, PaymentChange } from '../../shared/cash-day';
import type { CashDay, CashDayReport, CashMovement, CashMovementKind, ExpenseCategory, Payment } from '../../shared/money-types';
import { getDatabase, getSettingValue, now, parseDbTimestamp, withTxn } from '../db';
import { audit } from './audit';
import { hasPermission } from './authorization';
import { fromMinorUnits, OrderInputError, toMinorUnits } from './order-totals';
import { hasPrepaid, isPrepaidMethod, ledger, moneyFigures, moneyOnly, type LedgerEvent } from './sales-dataset';
import { PEOPLE } from './staff';
import { storeContext } from './store-context';

export interface NewCashEntry {
  kind: CashMovementKind;
  amount: number;
  userId: string;
  method?: string;
  categoryId?: number | null;
  note?: string | null;
  payoutId?: number | null;
  clientRequestId?: string | null;
}

/** Money in or out apart from client payments, on the open day if there is one. Call inside a transaction. */
export function addCashEntry(entry: NewCashEntry): CashMovement {
  const db = getDatabase();
  const { lastInsertRowid } = db.prepare(`INSERT INTO cash_movements
      (cash_day_id, kind, method, amount, category_id, note, payout_id, business_date, at, user_id, client_request_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    openDayRow()?.id ?? null, entry.kind, entry.method ?? 'cash', entry.amount, entry.categoryId ?? null, entry.note ?? null,
    entry.payoutId ?? null, storeContext().today, now(), entry.userId, entry.clientRequestId ?? null,
  );
  return db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(lastInsertRowid) as CashMovement;
}

const openDayRow = () => getDatabase().prepare("SELECT * FROM cash_days WHERE drawer_id = 'main' AND status = 'open'").get() as CashDay | undefined;
const lastClosed = () => getDatabase().prepare("SELECT * FROM cash_days WHERE drawer_id = 'main' AND status = 'closed' ORDER BY number DESC LIMIT 1")
  .get() as CashDay | undefined;

function dayOf(id: unknown): CashDay {
  const day = getDatabase().prepare('SELECT * FROM cash_days WHERE id = ?').get(id) as CashDay | undefined;
  if (!day) throw new OrderInputError('Day not found', 404);
  return day;
}

const nameOf = (id: string) =>
  (getDatabase().prepare('SELECT name FROM users WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '—';

/** A sum of zero or more from a request, in minor units; null when it is left out. */
function units(value: unknown, name: string): number | null {
  if (value === undefined || value === null || value === '') return null;
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(number) || number < 0) throw new OrderInputError(`${name} must be zero or more`);
  return toMinorUnits(number);
}

function required(value: unknown, name: string): number {
  const result = units(value, name);
  if (result === null) throw new OrderInputError(`${name} is required`);
  return result;
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 200) : '');

function reasonOf(body: any): string {
  const reason = text(body.reason);
  if (!reason) throw new OrderInputError('A reason is required');
  return reason;
}

const stale = (message: string, current: CashDay) => new OrderInputError(message, 409, { code: 'stale', current });

/** The version the person was looking at must still be the current one. */
function fresh(day: CashDay, version: unknown): void {
  if (day.version !== version) throw stale('The day has been changed by someone else', day);
}

/**
 * Money recorded while no day was open belongs to the day opened next: whatever is newer than the last close, or
 * before the first day ever, today's. A correction goes where the payment it corrects went.
 */
function pickUp(dayId: number, since: string | null): void {
  const db = getDatabase();
  const [where, value] = since ? ['at >= ?', since] : ['business_date >= ?', storeContext().today];
  db.prepare(`UPDATE payments SET cash_day_id = ? WHERE cash_day_id IS NULL AND kind <> 'correction' AND ${where}`).run(dayId, value);
  db.prepare(`UPDATE cash_movements SET cash_day_id = ? WHERE cash_day_id IS NULL AND ${where}`).run(dayId, value);
  const loose = db.prepare("SELECT id, client_request_id FROM payments WHERE cash_day_id IS NULL AND kind = 'correction' ORDER BY id")
    .all() as Payment[];
  const follow = db.prepare('UPDATE payments SET cash_day_id = ? WHERE id = ? AND EXISTS (SELECT 1 FROM payments WHERE id = ? AND cash_day_id = ?)');
  for (const row of loose) follow.run(dayId, row.id, Number(row.client_request_id?.split(':')[1]), dayId);
}

/** What each method should hold, in minor units. Cash counts the float and the drawer's own entries. */
function expected(day: CashDay): Map<string, number> {
  const db = getDatabase();
  const totals = new Map([['cash', toMinorUnits(day.opening_float)]]);
  const add = (method: string, value: number) => totals.set(method, (totals.get(method) ?? 0) + value);
  const payments = db.prepare('SELECT method, amount, tip FROM payments WHERE cash_day_id = ?').all(day.id) as Payment[];
  for (const row of payments) add(row.method, toMinorUnits(row.amount) + toMinorUnits(row.tip));
  const movements = db.prepare("SELECT kind, amount FROM cash_movements WHERE cash_day_id = ? AND method = 'cash' AND voided_at IS NULL")
    .all(day.id) as CashMovement[];
  for (const row of movements) add('cash', (row.kind === 'in' ? 1 : -1) * toMinorUnits(row.amount));
  return totals;
}

/** Points, vouchers and packages are listed, but there is nothing to count. */
const uncounted = (method: string) => method === 'wallet' || isPrepaidMethod(method);

const ORDER = ['cash', 'card', 'upi'];
const rank = (method: string) => (uncounted(method) ? ORDER.length + 1 : ORDER.includes(method) ? ORDER.indexOf(method) : ORDER.length);

/**
 * Whether a ledger event belongs to the open day: its payment row's day, else where the bill's or the refund's
 * money went, else by its time, as `pickUp` does for money.
 */
function onOpenDay(day: CashDay): (event: LedgerEvent) => boolean {
  const db = getDatabase();
  const billRow = db.prepare("SELECT cash_day_id FROM payments WHERE bill_id = ? AND kind = 'payment' ORDER BY id DESC LIMIT 1");
  const refundRow = db.prepare('SELECT cash_day_id FROM payments WHERE refund_id = ? LIMIT 1');
  const since = (db.prepare("SELECT closed_at FROM cash_days WHERE drawer_id = 'main' AND number < ? ORDER BY number DESC LIMIT 1")
    .get(day.number) as { closed_at: string } | undefined)?.closed_at;
  return (event) => {
    if (event.cash_day_id !== undefined) return event.cash_day_id === day.id;
    const row = (event.bill_id !== null ? billRow.get(event.bill_id)
      : event.refund_id !== null ? refundRow.get(event.refund_id) : undefined) as { cash_day_id: number | null } | undefined;
    if (row) return row.cash_day_id === day.id;
    return since ? parseDbTimestamp(event.at) >= parseDbTimestamp(since) : event.date >= day.business_date;
  };
}

type EntryRow = CashMovement & { category_key: ExpenseCategory['key']; category_name: string | null; by_name: string | null };

/** The report as things stand now, with nothing counted. */
function liveReport(day: CashDay): DayReport {
  const db = getDatabase();
  const sum = (sql: string) => toMinorUnits((db.prepare(sql).get(day.id) as { total: number | null }).total ?? 0);
  // A bill counts on the day of the payment that finished it.
  // Not `= 'paid'`: a refund made later does not take the sale off its day.
  const paidOnDay = `b.payment_status NOT IN ('unpaid', 'partial') AND ? =(SELECT cash_day_id FROM payments p
      WHERE p.bill_id = b.id AND p.kind = 'payment' ORDER BY p.id DESC LIMIT 1)`;
  const { bills } = db.prepare(`SELECT COUNT(*) AS bills FROM bills b WHERE ${paidOnDay}`).get(day.id) as { bills: number };
  const lineDiscounts = sum(`SELECT SUM(i.discount_amount) AS total FROM order_items i JOIN bills b ON b.order_id = i.order_id
      WHERE i.status <> 'cancelled' AND ${paidOnDay}`);

  const given = db.prepare(`SELECT u.name, SUM(t.amount) AS amount FROM tip_entries t JOIN payments p ON p.id = t.payment_id
      LEFT JOIN ${PEOPLE} u ON u.id = t.staff_id WHERE p.cash_day_id = ? GROUP BY t.staff_id ORDER BY u.name`)
    .all(day.id) as { name: string | null; amount: number }[];
  const unassigned = sum('SELECT SUM(tip) AS total FROM payments WHERE cash_day_id = ?')
    - given.reduce((all, tip) => all + toMinorUnits(tip.amount), 0);

  const entries = db.prepare(`SELECT m.*, c.key AS category_key, c.name AS category_name, u.name AS by_name FROM cash_movements m
      LEFT JOIN expense_categories c ON c.id = m.category_id LEFT JOIN users u ON u.id = m.user_id
      WHERE m.cash_day_id = ? ORDER BY m.id`).all(day.id) as EntryRow[];

  const net = sum(`SELECT SUM(amount) AS total FROM payments WHERE cash_day_id = ? AND ${moneyOnly('method')}`);
  const ctx = storeContext();
  const advance = hasPrepaid() ? moneyFigures(net, ledger(ctx).filter(onOpenDay(day)), ctx) : null;

  return {
    salon: getSettingValue('business_name') || 'FloSalon',
    number: day.number,
    revision: 0,
    business_date: day.business_date,
    opened_at: day.opened_at,
    opened_by: nameOf(day.opened_by),
    closed_at: null,
    closed_by: null,
    opening_float: day.opening_float,
    bills,
    // A bill's subtotal is already less its line discounts.
    gross: fromMinorUnits(sum(`SELECT SUM(subtotal) AS total FROM bills b WHERE ${paidOnDay}`) + lineDiscounts),
    discounts: fromMinorUnits(sum(`SELECT SUM(discount_amount) AS total FROM bills b WHERE ${paidOnDay}`) + lineDiscounts),
    tax: fromMinorUnits(sum(`SELECT SUM(tax_amount) AS total FROM bills b WHERE ${paidOnDay}`)),
    refunds: fromMinorUnits(-sum(`SELECT SUM(amount) AS total FROM payments
      WHERE cash_day_id = ? AND kind = 'refund' AND ${moneyOnly('method')}`)),
    net: fromMinorUnits(net),
    ...(advance ? { advance } : {}),
    tips: [...given, ...(unassigned ? [{ name: null, amount: fromMinorUnits(unassigned) }] : [])],
    methods: [...expected(day)].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
      .map(([method, total]) => ({ method, expected: fromMinorUnits(total), counted: null, difference: null })),
    difference_reason: null,
    left_in_drawer: null,
    to_remove: null,
    entries: entries.map((row) => ({
      id: row.id, kind: row.kind, method: row.method, amount: row.amount, category_key: row.category_key, category_name: row.category_name,
      note: row.note, by: row.by_name ?? '—', at: row.at, voided: !!row.voided_at, void_reason: row.void_reason,
    })),
  };
}

export function currentDay(): CurrentDay {
  const day = openDayRow();
  return {
    day: day ? { id: day.id, version: day.version, report: liveReport(day) } : null,
    suggested_float: lastClosed()?.left_in_drawer ?? 0,
  };
}

export function openDay(userId: string, body: any): CurrentDay {
  const float = fromMinorUnits(required(body.opening_float, 'Cash in the drawer'));
  return withTxn(() => {
    const db = getDatabase();
    const open = openDayRow();
    if (open) throw stale('The day is already open', open);
    const since = lastClosed()?.closed_at ?? null;
    const { number } = db.prepare("SELECT COALESCE(MAX(number), 0) + 1 AS number FROM cash_days WHERE drawer_id = 'main'").get() as { number: number };
    const id = Number(db.prepare('INSERT INTO cash_days (number, business_date, opened_at, opened_by, opening_float) VALUES (?, ?, ?, ?, ?)')
      .run(number, storeContext().today, now(), userId, float).lastInsertRowid);
    pickUp(id, since);
    audit({ userId, action: 'cash.opened', entity: 'cash_day', entityId: id, amount: float });
    return currentDay();
  });
}

const EXPENSE_METHODS = ['cash', 'card', 'upi', 'other'];

export function addMovement(userId: string, body: any): { movement: CashMovement } {
  const kind = body.kind as 'in' | 'out' | 'expense';
  if (!['in', 'out', 'expense'].includes(kind)) throw new OrderInputError('Unknown kind of entry');
  const requestId = body.client_request_id ?? null;
  if (requestId !== null && (typeof requestId !== 'string' || !/^[\w-]{1,64}$/.test(requestId))) throw new OrderInputError('Invalid request id');
  const amount = required(body.amount, 'Amount');
  if (amount === 0) throw new OrderInputError('Amount must be more than zero');
  const note = text(body.note);
  const expense = kind === 'expense';
  if (!expense && !note) throw new OrderInputError('A note is required');
  const method = expense ? body.method ?? 'cash' : 'cash';
  if (!EXPENSE_METHODS.includes(method)) throw new OrderInputError('Unknown payment method');

  return withTxn(() => {
    const db = getDatabase();
    const earlier = requestId && db.prepare('SELECT * FROM cash_movements WHERE client_request_id = ?').get(requestId) as CashMovement | undefined;
    if (earlier) return { movement: earlier };
    if (!openDayRow()) throw new OrderInputError('Open the day first', 409);
    const category = expense
      ? db.prepare('SELECT id FROM expense_categories WHERE id = ? AND is_active = 1').get(body.category_id) as { id: number } | undefined
      : undefined;
    if (expense && !category) throw new OrderInputError('Choose a category');
    const movement = addCashEntry({
      kind, amount: fromMinorUnits(amount), userId, method, categoryId: category?.id, note: note || null, clientRequestId: requestId,
    });
    audit({ userId, action: `cash.${kind}`, entity: 'cash_movement', entityId: movement.id, amount: movement.amount, after: { method } });
    return { movement };
  });
}

export function voidMovement(id: unknown, userId: string, body: any): { movement: CashMovement } {
  const reason = reasonOf(body);
  return withTxn(() => {
    const db = getDatabase();
    const read = () => db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(id) as CashMovement | undefined;
    const row = read();
    if (!row) throw new OrderInputError('Entry not found', 404);
    if (row.voided_at) return { movement: row };
    // A payout is cancelled where it was made, or its records would no longer match.
    if (row.kind === 'payout' || row.payout_id) throw new OrderInputError('Cancel this payout under Pay', 409);
    if (row.cash_day_id !== openDayRow()?.id) throw new OrderInputError('The day of this entry is closed', 409);
    db.prepare('UPDATE cash_movements SET voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?').run(now(), userId, reason, row.id);
    audit({ userId, action: 'cash.voided', entity: 'cash_movement', entityId: row.id, amount: row.amount, reason });
    return { movement: read()! };
  });
}

export const listCategories = () => getDatabase().prepare('SELECT * FROM expense_categories ORDER BY sort_order, id').all() as ExpenseCategory[];

export function addCategory(body: any): { categories: ExpenseCategory[] } {
  const name = text(body.name).slice(0, 40);
  if (!name) throw new OrderInputError('Name is required');
  return withTxn(() => {
    if (listCategories().some((category) => category.name?.toLowerCase() === name.toLowerCase())) {
      throw new OrderInputError('This category already exists', 409);
    }
    getDatabase().prepare('INSERT INTO expense_categories (name, sort_order) SELECT ?, COALESCE(MAX(sort_order), 0) + 1 FROM expense_categories').run(name);
    return { categories: listCategories() };
  });
}

/** Categories are hidden, never removed: past expenses name them. */
export function setCategoryActive(id: unknown, body: any): { categories: ExpenseCategory[] } {
  if (typeof body.is_active !== 'boolean') throw new OrderInputError('is_active is required');
  const { changes } = getDatabase().prepare('UPDATE expense_categories SET is_active = ? WHERE id = ?').run(body.is_active ? 1 : 0, id);
  if (!changes) throw new OrderInputError('Category not found', 404);
  return { categories: listCategories() };
}

const reportsOf = (dayId: number) => getDatabase().prepare('SELECT * FROM cash_day_reports WHERE cash_day_id = ? ORDER BY revision')
  .all(dayId) as CashDayReport[];

export function closeDay(id: unknown, userId: string, body: any): PastDayView {
  const left = required(body.left_in_drawer, 'Left in drawer');
  const counted = body.counted && typeof body.counted === 'object' ? body.counted as Record<string, unknown> : {};
  const reason = text(body.reason);

  return withTxn(() => {
    const db = getDatabase();
    const day = dayOf(id);
    fresh(day, body.version);
    if (day.status !== 'open') throw stale('The day is already closed', day);

    const report = liveReport(day);
    if (Object.keys(counted).some((method) => uncounted(method) || !report.methods.some((row) => row.method === method))) {
      throw new OrderInputError('The payments of the day have changed. Check the count again.', 409);
    }
    const methods: DayMethod[] = report.methods.map((row) => {
      const value = row.method === 'cash' ? required(counted.cash, 'Counted cash') : units(counted[row.method], 'Counted');
      return value === null ? row : { ...row, counted: fromMinorUnits(value), difference: fromMinorUnits(value - toMinorUnits(row.expected)) };
    });
    const differs = methods.some((row) => row.difference);
    if (differs && !reason) throw new OrderInputError('Give a reason for the difference', 400, { code: 'reason_needed' });
    const cash = methods.find((row) => row.method === 'cash')!;
    const toRemove = toMinorUnits(cash.counted!) - left;
    if (toRemove < 0) throw new OrderInputError('More is left in the drawer than was counted');

    const at = now();
    const stored: DayReport = {
      ...report, revision: reportsOf(day.id).length + 1, methods, closed_at: at, closed_by: nameOf(userId),
      difference_reason: differs ? reason : null, left_in_drawer: fromMinorUnits(left), to_remove: fromMinorUnits(toRemove),
    };
    db.prepare('INSERT INTO cash_day_reports (cash_day_id, revision, report, created_at, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(day.id, stored.revision, JSON.stringify(stored), at, userId);
    db.prepare(`UPDATE cash_days SET status = 'closed', closed_at = ?, closed_by = ?, left_in_drawer = ?, counted = ?, difference_reason = ?,
        version = version + 1 WHERE id = ?`).run(at, userId, stored.left_in_drawer,
      JSON.stringify(Object.fromEntries(methods.filter((row) => row.counted !== null).map((row) => [row.method, row.counted]))),
      stored.difference_reason, day.id);
    audit({ userId, action: 'cash.closed', entity: 'cash_day', entityId: day.id, amount: cash.difference, reason: stored.difference_reason });
    return dayView(day.id, userId);
  });
}

export function reopenDay(id: unknown, userId: string, body: any): CurrentDay {
  const reason = reasonOf(body);
  return withTxn(() => {
    const db = getDatabase();
    const day = dayOf(id);
    fresh(day, body.version);
    if (openDayRow()) throw new OrderInputError('Close the open day first', 409);
    if (day.id !== lastClosed()?.id) throw new OrderInputError('Only the latest closed day can be reopened', 409);
    db.prepare("UPDATE cash_days SET status = 'open', version = version + 1 WHERE id = ?").run(day.id);
    db.prepare('UPDATE cash_day_reports SET reopen_reason = ? WHERE cash_day_id = ? AND revision = ?')
      .run(reason, day.id, reportsOf(day.id).length);
    // Money taken since the close would otherwise be passed over by the next opening.
    pickUp(day.id, day.closed_at);
    audit({ userId, action: 'cash.reopened', entity: 'cash_day', entityId: day.id, reason });
    return currentDay();
  });
}

/**
 * A stored report never changes. A payment correction made afterwards keeps the day of its payment, so the
 * difference shows here, against the latest report.
 */
function changesSince(day: CashDay, report: DayReport): PaymentChange[] {
  const current = expected(day);
  const stored = new Map(report.methods.map((row) => [row.method, toMinorUnits(row.expected)]));
  return [...new Set([...stored.keys(), ...current.keys()])]
    .map((method) => ({ method, amount: (current.get(method) ?? 0) - (stored.get(method) ?? 0) }))
    .filter((change) => change.amount)
    .map((change) => ({ ...change, amount: fromMinorUnits(change.amount) }));
}

export function pastDays(): { days: PastDay[] } {
  const days = getDatabase().prepare('SELECT * FROM cash_days WHERE id IN (SELECT cash_day_id FROM cash_day_reports) ORDER BY number DESC')
    .all() as CashDay[];
  return {
    days: days.map((day) => {
      const report = JSON.parse(reportsOf(day.id).at(-1)!.report) as DayReport;
      return {
        id: day.id, number: day.number, business_date: day.business_date, status: day.status, closed_by: report.closed_by,
        differences: report.methods.filter((row) => row.difference).map((row) => ({ method: row.method, amount: row.difference! })),
        changed: day.status === 'closed' && changesSince(day, report).length > 0,
      };
    }),
  };
}

export function dayView(id: unknown, userId: string, revision?: unknown): PastDayView {
  const day = dayOf(id);
  const reports = reportsOf(day.id);
  const latest = reports.at(-1);
  const row = revision === undefined ? latest : reports.find((entry) => entry.revision === Number(revision));
  if (!row) throw new OrderInputError('Report not found', 404);
  const report = JSON.parse(row.report) as DayReport;
  const current = row === latest && day.status === 'closed';
  return {
    id: day.id, status: day.status, version: day.version, report,
    revisions: reports.map((entry) => entry.revision),
    reopen_reason: row.reopen_reason,
    changes: current ? changesSince(day, report) : [],
    can_reopen: current && !openDayRow() && lastClosed()?.id === day.id && hasPermission(userId, 'cash.reopen'),
  };
}
