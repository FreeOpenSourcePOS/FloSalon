/** What staff are owed, the commission rules and the payouts (docs/design/money.md 6 and 7). */
import {
  BEFORE_CASH_DAYS, COMMISSION_BASES, COMMISSION_KINDS, COMMISSION_TARGETS, type CashMovement, type CommissionRule, type Payout,
} from '../../shared/money-types';
import { PAYOUT_METHODS, type PayDetails, type PayDue, type PayReport, type PayRules, type UnpaidTips } from '../../shared/pay';
import { getDatabase, now, upsertSettings, withTxn } from '../db';
import { audit } from './audit';
import { hasPermission } from './authorization';
import { addCashEntry } from './cash-day';
import { commissionBase, people } from './commission';
import { lineMoney } from './line-money';
import { fromMinorUnits, OrderInputError, toMinorUnits } from './order-totals';
import { storeContext } from './store-context';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The asked period; by default this month up to today. */
export function period(query: any): { from: string; to: string } {
  const { today } = storeContext();
  const date = (value: unknown, fallback: string) => {
    if (value === undefined || value === '') return fallback;
    if (typeof value !== 'string' || !DATE.test(value)) throw new OrderInputError('Invalid date');
    return value;
  };
  return { from: date(query.from, `${today.slice(0, 8)}01`), to: date(query.to, today) };
}

const nameOf = () => new Map(people().map((person) => [person.id, person.name]));

const amountOf = (rows: { amount: number }[]) => rows.reduce((all, row) => all + toMinorUnits(row.amount), 0);

const commissionRows = (where: string, ...values: unknown[]) => getDatabase().prepare(`SELECT e.*, b.bill_number, i.product_name AS item_name,
    p.kind AS item_kind FROM commission_entries e LEFT JOIN bills b ON b.id = e.bill_id LEFT JOIN order_items i ON i.id = e.order_item_id
    LEFT JOIN products p ON p.id = i.product_id WHERE ${where} ORDER BY e.id`).all(...values) as any[];

const tipRows = (where: string, ...values: unknown[]) => getDatabase().prepare(`SELECT t.*, b.bill_number FROM tip_entries t
    LEFT JOIN bills b ON b.id = t.bill_id WHERE ${where} ORDER BY t.id`).all(...values) as any[];

/** Everything of a person not yet paid out, up to a date. A negative sum is carried forward. */
function unpaid(staffId: string, to: string) {
  const entries = commissionRows('e.staff_id = ? AND e.payout_id IS NULL AND e.business_date <= ?', staffId, to);
  const tips = tipRows('t.staff_id = ? AND t.payout_id IS NULL AND t.business_date <= ?', staffId, to);
  return { entries, tips };
}

function dueOf({ entries, tips }: ReturnType<typeof unpaid>): PayDue {
  const commission = amountOf(entries.filter((row) => row.bill_id !== null));
  const adjustments = amountOf(entries.filter((row) => row.bill_id === null));
  const tipped = amountOf(tips);
  return {
    commission: fromMinorUnits(commission), tips: fromMinorUnits(tipped), adjustments: fromMinorUnits(adjustments),
    total: fromMinorUnits(commission + adjustments + tipped),
  };
}

/** Paid lines of the period that name nobody, so they earn nobody anything. */
function nobody(from: string, to: string): PayReport['nobody'] {
  const rows = getDatabase().prepare(`SELECT i.id, i.order_id FROM order_items i JOIN bills b ON b.order_id = i.order_id
    WHERE b.payment_status NOT IN ('unpaid', 'partial') AND i.status <> 'cancelled' AND COALESCE(i.performed_by_user_id, '') = ''
      AND (SELECT CASE WHEN p.cash_day_id IS '${BEFORE_CASH_DAYS}' THEN NULL ELSE p.business_date END FROM payments p
        WHERE p.bill_id = b.id AND p.kind = 'payment' ORDER BY p.id DESC LIMIT 1) BETWEEN ? AND ?`)
    .all(from, to) as { id: number; order_id: number }[];
  const orders = new Map([...new Set(rows.map((row) => row.order_id))].map((id) => [id, lineMoney(id)]));
  const amount = rows.reduce((all, row) => all + toMinorUnits(orders.get(row.order_id)!.find((line) => line.order_item_id === row.id)!.base), 0);
  return { count: rows.length, amount: fromMinorUnits(amount) };
}

export function payReport(query: any): PayReport {
  const { from, to } = period(query);
  const entries = commissionRows('e.business_date <= ? AND (e.business_date >= ? OR e.payout_id IS NULL)', to, from);
  const tips = tipRows('t.business_date <= ? AND (t.business_date >= ? OR t.payout_id IS NULL)', to, from);
  const names = nameOf();
  const ids = [...new Set([...entries, ...tips].map((row) => row.staff_id as string))];
  const rows = ids.map((staffId) => {
    const own = entries.filter((row) => row.staff_id === staffId);
    const ownTips = tips.filter((row) => row.staff_id === staffId);
    const dated = own.filter((row) => row.business_date >= from);
    const base = (products: boolean) => fromMinorUnits(dated.filter((row) => row.bill_id !== null && (row.item_kind === 'retail') === products)
      .reduce((all, row) => all + toMinorUnits(row.base), 0));
    return {
      staff_id: staffId,
      name: names.get(staffId) ?? '—',
      services_base: base(false),
      product_base: base(true),
      commission: fromMinorUnits(amountOf(dated.filter((row) => row.bill_id !== null))),
      tips: fromMinorUnits(amountOf(ownTips.filter((row) => row.business_date >= from))),
      adjustments: fromMinorUnits(amountOf(dated.filter((row) => row.bill_id === null))),
      due: dueOf({ entries: own.filter((row) => row.payout_id === null), tips: ownTips.filter((row) => row.payout_id === null) }).total,
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return { from, to, rows, nobody: nobody(from, to) };
}

export function payDetails(staffId: string, query: any): PayDetails {
  const { from, to } = period(query);
  const name = personName(staffId);
  const entries = commissionRows('e.staff_id = ? AND e.business_date BETWEEN ? AND ?', staffId, from, to);
  return {
    from, to, name,
    due: dueOf(unpaid(staffId, to)),
    lines: entries.filter((row) => row.bill_id !== null).map((row) => ({
      id: row.id, business_date: row.business_date, bill_number: row.bill_number, item_name: row.item_name, share: row.share,
      base: row.base, rule_kind: row.rule_kind, rule_value: row.rule_value, amount: row.amount,
      refund: row.refund_id !== null, paid: row.payout_id !== null,
    })),
    adjustments: entries.filter((row) => row.bill_id === null)
      .map((row) => ({ id: row.id, business_date: row.business_date, amount: row.amount, reason: row.reason, paid: row.payout_id !== null })),
    tips: tipRows('t.staff_id = ? AND t.business_date BETWEEN ? AND ?', staffId, from, to)
      .map((row) => ({
        id: row.id, business_date: row.business_date, bill_number: row.bill_number, method: row.method, amount: row.amount,
        paid: row.payout_id !== null,
      })),
    payouts: getDatabase().prepare('SELECT * FROM payouts WHERE staff_id = ? ORDER BY id DESC LIMIT 50').all(staffId) as Payout[],
  };
}

export function unpaidTips(): UnpaidTips {
  const rows = getDatabase().prepare('SELECT staff_id, SUM(amount) AS amount FROM tip_entries WHERE payout_id IS NULL GROUP BY staff_id')
    .all() as { staff_id: string; amount: number }[];
  const names = nameOf();
  return {
    rows: rows.map((row) => ({ staff_id: row.staff_id, name: names.get(row.staff_id) ?? '—', amount: fromMinorUnits(toMinorUnits(row.amount)) }))
      .filter((row) => row.amount > 0).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export function payRules(): PayRules {
  const db = getDatabase();
  return {
    rules: db.prepare('SELECT * FROM commission_rules ORDER BY id').all() as CommissionRule[],
    base: commissionBase(),
    people: people(),
    categories: db.prepare('SELECT id, name FROM categories WHERE deleted_at IS NULL ORDER BY name').all() as PayRules['categories'],
    products: db.prepare('SELECT id, name FROM products WHERE deleted_at IS NULL AND sells IS NULL ORDER BY name').all() as PayRules['products'],
  };
}

/** One change: `{ rule }` adds or replaces the rule for that person and target, `{ remove: id }`, or `{ base }`. */
export function savePayRules(userId: string, body: any): PayRules {
  return withTxn(() => {
    const db = getDatabase();
    if (body?.base !== undefined) {
      if (!COMMISSION_BASES.includes(body.base)) throw new OrderInputError('Invalid base');
      audit({ userId, action: 'commission.base', entity: 'settings', before: { base: commissionBase() }, after: { base: body.base } });
      upsertSettings({ commission_base: body.base });
    } else if (body?.remove !== undefined) {
      const rule = db.prepare('SELECT * FROM commission_rules WHERE id = ?').get(body.remove) as CommissionRule | undefined;
      if (rule) {
        db.prepare('DELETE FROM commission_rules WHERE id = ?').run(rule.id);
        audit({ userId, action: 'commission.rule_removed', entity: 'commission_rule', entityId: rule.id, before: loggedRule(rule) });
      }
    } else {
      saveRule(userId, body?.rule ?? {});
    }
    return payRules();
  });
}

/** A rule as the activity log keeps it: with names, which last longer than ids. An empty `staff` is everyone. */
function loggedRule(rule: Pick<CommissionRule, 'staff_id' | 'target' | 'target_id' | 'kind' | 'value'>) {
  const table = rule.target === 'item' ? 'products' : 'categories';
  const item = rule.target_id
    ? (getDatabase().prepare(`SELECT name FROM ${table} WHERE id = ?`).get(rule.target_id) as { name: string } | undefined)?.name
    : undefined;
  return {
    staff: rule.staff_id ? personName(rule.staff_id) : '', target: rule.target, ...(item ? { item } : {}),
    commission: { kind: rule.kind, value: rule.value },
  };
}

function saveRule(userId: string, input: any): void {
  const db = getDatabase();
  const { target, kind } = input;
  if (!COMMISSION_TARGETS.includes(target) || !COMMISSION_KINDS.includes(kind)) throw new OrderInputError('Invalid rule');
  const value = typeof input.value === 'number' || (typeof input.value === 'string' && input.value.trim()) ? Number(input.value) : NaN;
  if (!Number.isFinite(value) || value < 0 || (kind === 'percent' && value > 100)) throw new OrderInputError('Invalid value');
  const staffId = input.staff_id || null;
  if (staffId && !people().some((person) => person.id === staffId)) throw new OrderInputError('Staff member not found', 404);
  const table = target === 'item' ? 'products' : target === 'category' ? 'categories' : null;
  const targetId = table ? String(input.target_id ?? '') : null;
  if (table && !db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(targetId)) throw new OrderInputError('Choose what the rule is for');

  const before = db.prepare(`SELECT * FROM commission_rules WHERE staff_id IS ? AND target = ? AND target_id IS ?`)
    .get(staffId, target, targetId) as CommissionRule | undefined;
  const id = before
    ? (db.prepare('UPDATE commission_rules SET kind = ?, value = ?, updated_at = ? WHERE id = ?').run(kind, value, now(), before.id), before.id)
    : Number(db.prepare('INSERT INTO commission_rules (staff_id, target, target_id, kind, value, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(staffId, target, targetId, kind, value, now()).lastInsertRowid);
  audit({
    userId, action: 'commission.rule', entity: 'commission_rule', entityId: id, before: before && loggedRule(before),
    after: loggedRule({ staff_id: staffId, target, target_id: targetId, kind, value }),
  });
}

const reasonOf = (body: any): string => {
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
  if (!reason) throw new OrderInputError('A reason is required');
  return reason;
};

const personName = (staffId: unknown): string => {
  const name = nameOf().get(String(staffId));
  if (name === undefined) throw new OrderInputError('Staff member not found', 404);
  return name;
};

export function addAdjustment(userId: string, body: any): { id: number } {
  const amount = typeof body.amount === 'number' || typeof body.amount === 'string' ? toMinorUnits(Number(body.amount)) : NaN;
  if (!Number.isFinite(amount) || !amount) throw new OrderInputError('Enter an amount');
  const reason = reasonOf(body);
  return withTxn(() => {
    personName(body.staff_id);
    const id = Number(getDatabase().prepare(`INSERT INTO commission_entries (staff_id, business_date, at, amount, reason)
      VALUES (?, ?, ?, ?, ?)`).run(body.staff_id, storeContext().today, now(), fromMinorUnits(amount), reason).lastInsertRowid);
    audit({ userId, action: 'pay.adjusted', entity: 'staff', entityId: body.staff_id, amount: fromMinorUnits(amount), reason });
    return { id };
  });
}

const payoutById = (id: unknown) => getDatabase().prepare('SELECT * FROM payouts WHERE id = ?').get(id) as Payout | undefined;

/**
 * Puts everything unpaid of a person up to `to` into one payout; with `tips_only`, the tips. Without `pay.manage`
 * only tips can be paid.
 */
export function createPayout(userId: string, body: any): { payout: Payout } {
  const requestId: unknown = body.client_request_id;
  if (typeof requestId !== 'string' || !/^[\w-]{1,64}$/.test(requestId)) throw new OrderInputError('Invalid request id');
  const tipsOnly = body.tips_only === true;
  if (!tipsOnly && !hasPermission(userId, 'pay.manage')) throw new OrderInputError('Only the owner can pay commission', 403);
  if (!PAYOUT_METHODS.includes(body.method)) throw new OrderInputError('Unknown payment method');
  const fromDrawer = body.method === 'cash' && body.from_drawer === true;
  const { to } = period({ to: body.to });

  return withTxn(() => {
    const db = getDatabase();
    const earlier = db.prepare('SELECT * FROM payouts WHERE client_request_id = ?').get(requestId) as Payout | undefined;
    if (earlier) {
      if (earlier.staff_id !== body.staff_id) throw new OrderInputError('This request id was already used', 409);
      return { payout: earlier };
    }
    const name = personName(body.staff_id);
    const open = unpaid(body.staff_id, to);
    const rows = { entries: tipsOnly ? [] : open.entries, tips: open.tips };
    const due = dueOf(rows);
    if (due.total <= 0) throw new OrderInputError('There is nothing to pay', 409);
    if (fromDrawer && !db.prepare("SELECT 1 FROM cash_days WHERE drawer_id = 'main' AND status = 'open'").get()) {
      throw new OrderInputError('Open the day first', 409);
    }
    const dates = [...rows.entries, ...rows.tips].map((row) => row.business_date as string).sort();
    const id = Number(db.prepare(`INSERT INTO payouts
        (staff_id, from_date, to_date, commission, tips, adjustments, total, method, paid_at, paid_by, client_request_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      body.staff_id, dates[0], to, due.commission, due.tips, due.adjustments, due.total, body.method, now(), userId, requestId,
    ).lastInsertRowid);
    const lock = (table: 'commission_entries' | 'tip_entries', ids: { id: number }[]) => {
      const set = db.prepare(`UPDATE ${table} SET payout_id = ? WHERE id = ?`);
      for (const row of ids) set.run(id, row.id);
    };
    lock('commission_entries', rows.entries);
    lock('tip_entries', rows.tips);
    if (fromDrawer) addCashEntry({ kind: 'payout', amount: due.total, userId, note: name, payoutId: id });
    audit({ userId, action: 'pay.payout', entity: 'payout', entityId: id, amount: due.total, after: { method: body.method } });
    return { payout: payoutById(id)! };
  });
}

/** What was paid is owed again. Cash taken from the drawer on a day now closed comes back on the open one. */
export function cancelPayout(id: unknown, userId: string, body: any): { payout: Payout } {
  const reason = reasonOf(body);
  return withTxn(() => {
    const db = getDatabase();
    const payout = payoutById(id);
    if (!payout) throw new OrderInputError('Payout not found', 404);
    if (payout.cancelled_at) return { payout };
    db.prepare('UPDATE payouts SET cancelled_at = ?, cancelled_by = ?, cancel_reason = ? WHERE id = ?').run(now(), userId, reason, payout.id);
    for (const table of ['commission_entries', 'tip_entries']) db.prepare(`UPDATE ${table} SET payout_id = NULL WHERE payout_id = ?`).run(payout.id);

    const taken = db.prepare("SELECT * FROM cash_movements WHERE payout_id = ? AND kind = 'payout' AND voided_at IS NULL")
      .get(payout.id) as CashMovement | undefined;
    if (taken) {
      const open = db.prepare("SELECT id FROM cash_days WHERE drawer_id = 'main' AND status = 'open'").get() as { id: number } | undefined;
      if (open && taken.cash_day_id === open.id) {
        db.prepare('UPDATE cash_movements SET voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?').run(now(), userId, reason, taken.id);
      } else {
        addCashEntry({ kind: 'in', amount: taken.amount, userId, note: personName(payout.staff_id), payoutId: payout.id });
      }
    }
    audit({ userId, action: 'pay.payout_cancelled', entity: 'payout', entityId: payout.id, amount: payout.total, reason });
    return { payout: payoutById(payout.id)! };
  });
}
