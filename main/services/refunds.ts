/**
 * Refunds and credit notes (docs/design/money.md 4). A refund is a record of its own: the bill and the rows that
 * paid it stay as they were.
 */
import { REFUND_REASONS, type Approval, type Refund, type RefundLine, type RefundReason } from '../../shared/money-types';
import { quantityAmount, refundTotal, type Refundable } from '../../shared/refund-math';
import { businessDateForInstant } from '../../shared/business-date';
import { getAllSettings, getDatabase, now, parseDbTimestamp, withTxn } from '../db';
import { approve } from './approval';
import { audit } from './audit';
import { onRefund } from './bill-hooks';
import { lineMoney } from './line-money';
import { fromMinorUnits as money, OrderInputError, returnStock, toMinorUnits as units } from './order-totals';
import { addPayment } from './payments';
import { storeContext } from './store-context';

interface TaxPart {
  title: string;
  rate: number;
  /** Minor units. */
  amount: number;
}

const list = (json: string | null): any[] => {
  try { const parsed = JSON.parse(json || '[]'); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
};

const total = <T>(rows: T[], value: (row: T) => number) => rows.reduce((sum, row) => sum + value(row), 0);

/** The line's tax by component, adding up to `tax` exactly. */
function taxParts(breakdown: string | null, tax: number): TaxPart[] {
  if (!tax) return [];
  const parts = list(breakdown).map((part) => ({ title: String(part.title), rate: Number(part.rate) || 0, amount: units(Number(part.amount) || 0) }));
  if (!parts.length) parts.push({ title: 'Tax', rate: 0, amount: 0 });
  parts[parts.length - 1].amount += tax - total(parts, (part) => part.amount);
  return parts;
}

const partKey = (part: { title: string; rate: number }) => `${part.title}|${part.rate}`;

/** What is left of a paid bill, in minor units. Read it inside the transaction that takes from it. */
function remaining(billId: unknown) {
  const db = getDatabase();
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(billId) as any;
  if (!bill) throw new OrderInputError('Bill not found', 404);
  if (bill.payment_status !== 'paid') throw new OrderInputError('Only a paid bill can be refunded', 409);

  const items = new Map((db.prepare(`SELECT i.id, i.product_id, i.product_name, i.quantity, i.tax_breakdown,
      p.kind, p.track_inventory, p.deleted_at
    FROM order_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = ?`).all(bill.order_id) as any[])
    .map((item) => [item.id, item]));
  const earlier = db.prepare(`SELECT l.* FROM refund_lines l JOIN refunds r ON r.id = l.refund_id WHERE r.bill_id = ?`)
    .all(bill.id) as RefundLine[];
  const lines = lineMoney(bill.order_id).map((line) => {
    const item = items.get(line.order_item_id);
    const before = earlier.filter((row) => row.order_item_id === line.order_item_id);
    const net = units(line.net);
    const refunded = total(before, (row) => units(row.amount));
    const taxed = new Map<string, number>();
    for (const part of before.flatMap((row) => list(row.tax_breakdown))) {
      taxed.set(partKey(part), (taxed.get(partKey(part)) ?? 0) + units(part.amount));
    }
    return {
      id: line.order_item_id, item, net, refunded,
      quantity: item.quantity as number,
      left: net - refunded,
      leftQuantity: item.quantity - total(before, (row) => row.quantity),
      tax: taxParts(item.tax_breakdown, units(line.tax)),
      taxed,
    };
  });

  // Refunds are negative rows, so these are already net of them.
  const paid = db.prepare('SELECT method, SUM(amount) AS amount, SUM(tip) AS tip FROM payments WHERE bill_id = ? GROUP BY method ORDER BY MIN(id)')
    .all(bill.id) as { method: string; amount: number; tip: number }[];
  const methods = paid.map((row) => ({ method: row.method, left: units(row.amount), tip: units(row.tip) }));
  const refunds = db.prepare('SELECT total FROM refunds WHERE bill_id = ?').all(bill.id) as { total: number }[];
  return {
    bill, lines, methods,
    left: units(bill.total) - total(refunds, (row) => units(row.total)),
    step: bill.round_off && Number.isInteger(bill.total) ? units(1) : 1,
  };
}

/** Points go back only as points; money methods share what money paid. */
const moneyLeft = (methods: { method: string; left: number }[]) =>
  total(methods.filter((row) => row.method !== 'wallet'), (row) => row.left);

/**
 * India allows a credit note to reduce tax until 30 November after the bill's financial year (April to March).
 * Not confirmed by an accountant (money.md 14).
 */
function taxAdjustable(country: string, bill: any): boolean {
  if (country !== 'IN' || !bill.tax_amount) return true;
  const { timezone, businessDayStart, today } = storeContext();
  const sold = businessDateForInstant({ instant: parseDbTimestamp(bill.created_at), timezone, startTime: businessDayStart });
  const [year, month] = sold.split('-').map(Number);
  return today <= `${month >= 4 ? year + 1 : year}-11-30`;
}

/** What the document is called. Not confirmed by an accountant for composition dealers (money.md 14). */
function documentKind(bill: any) {
  let mode: unknown;
  try { mode = JSON.parse(bill.tax_snapshot)?.mode; } catch { /* a bill from before tax was recorded */ }
  const composition = mode === 'composition';
  return { title: composition || bill.tax_amount > 0 ? 'credit_note' as const : 'refund_receipt' as const, composition };
}

export function refundable(billId: unknown): Refundable {
  const state = remaining(billId);
  const { bill } = state;
  const country = getAllSettings().country || 'IN';
  const client = bill.customer_id ? getDatabase().prepare('SELECT name FROM customers WHERE id = ?').get(bill.customer_id) as { name: string } | undefined : undefined;
  const cash = moneyLeft(state.methods);
  return {
    bill: { id: bill.id, bill_number: bill.bill_number, total: bill.total },
    client_name: client?.name ?? null,
    lines: state.lines.map((line) => ({
      order_item_id: line.id,
      name: line.item.product_name,
      stocked: line.item.kind === 'retail' && !!line.item.track_inventory,
      quantity: line.quantity,
      left_quantity: line.leftQuantity,
      net: money(line.net),
      left: money(line.left),
    })),
    methods: state.methods.map((row) => ({
      method: row.method,
      left: money(Math.max(0, row.method === 'wallet' ? row.left : Math.min(row.left, cash))),
    })),
    left: money(state.left),
    whole_units: state.step > 1,
    tip: money(total(state.methods, (row) => Math.max(0, row.tip))),
    tax_adjustable: taxAdjustable(country, bill),
  };
}

export interface RefundDocument {
  title: 'credit_note' | 'refund_receipt';
  composition: boolean;
  seller: { name: string; address: string; phone: string; tax_id: string };
  client: { name: string; gstin: string | null } | null;
  original: { number: string; date: string };
  /** Tip given back with this refund; it is not part of the total. */
  tip: number;
}

export function getRefund(id: unknown) {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM refunds WHERE id = ?').get(id) as Refund | undefined;
  if (!row) throw new OrderInputError('Refund not found', 404);
  return {
    ...row,
    document: JSON.parse(row.document) as RefundDocument,
    lines: db.prepare(`SELECT l.*, i.product_name AS name FROM refund_lines l LEFT JOIN order_items i ON i.id = l.order_item_id
      WHERE l.refund_id = ? ORDER BY l.id`).all(row.id) as (RefundLine & { name: string })[],
    payments: db.prepare('SELECT method, amount, tip FROM payments WHERE refund_id = ? ORDER BY id')
      .all(row.id) as { method: string; amount: number; tip: number }[],
  };
}

export type FullRefund = ReturnType<typeof getRefund>;

/** Newest first; with `billId`, those of one bill. */
export function listRefunds(billId?: unknown): FullRefund[] {
  const db = getDatabase();
  const ids = (billId
    ? db.prepare('SELECT id FROM refunds WHERE bill_id = ? ORDER BY id DESC').all(billId)
    : db.prepare('SELECT id FROM refunds ORDER BY id DESC LIMIT 200').all()) as { id: number }[];
  return ids.map(({ id }) => getRefund(id));
}

/** Such as CN-261230-0001: a series of its own, 16 characters at most (CGST rule 53(1A)). */
function nextNumber(): string {
  const series = `CN-${storeContext().today.replace(/-/g, '').slice(2)}-`;
  const { last } = getDatabase().prepare('SELECT MAX(CAST(substr(number, ?) AS INTEGER)) AS last FROM refunds WHERE number LIKE ?')
    .get(series.length + 1, `${series}%`) as { last: number | null };
  return series + String((last ?? 0) + 1).padStart(4, '0');
}

const invalid = (message: string): never => { throw new OrderInputError(message); };

/** A sum from a request, in minor units. */
function sumOf(value: unknown): number {
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? units(number) : invalid('Amounts must be zero or more');
}

type State = ReturnType<typeof remaining>;

/** The lines asked for, checked against what is left of each. */
function chosenLines(state: State, input: unknown) {
  if (!Array.isArray(input) || !input.length) invalid('Choose what to refund');
  const seen = new Set<number>();
  return (input as any[]).map((wanted) => {
    const line = state.lines.find((entry) => entry.id === Number(wanted?.order_item_id));
    if (!line || seen.has(line.id)) return invalid('Invalid line');
    seen.add(line.id);
    const quantity = Number(wanted.quantity ?? 0);
    if (!Number.isInteger(quantity) || quantity < 0) invalid('Invalid quantity');
    if (quantity > line.leftQuantity) throw new OrderInputError('That is more than what is left to refund', 409);
    const amount = wanted.amount === undefined || wanted.amount === null ? quantityAmount(line, quantity) : sumOf(wanted.amount);
    if (amount <= 0) invalid('Each line needs an amount');
    if (amount > line.left) throw new OrderInputError('That is more than what is left to refund', 409);
    const restock = wanted.restock === true && quantity > 0;
    if (restock && line.item.kind !== 'retail') invalid('Only products go back to stock');

    // Worked out on the running total, so that the parts of a line add up to its tax exactly.
    const tax = line.tax.map((part) => ({
      title: part.title, rate: part.rate,
      amount: Math.round((part.amount * (line.refunded + amount)) / line.net) - (line.taxed.get(partKey(part)) ?? 0),
    }));
    return { line, quantity, amount, restock, tax, taxAmount: total(tax, (part) => part.amount) };
  });
}

/** How the money goes back, and whether that takes the owner. */
function moneyBack(state: State, input: unknown, sum: number, country: string) {
  const back = (Array.isArray(input) ? input : [])
    .map((row: any) => ({ method: row?.method as string, amount: sumOf(row?.amount) }))
    .filter((row) => row.amount > 0);
  const allowed = new Set([...state.methods.map((row) => row.method), 'cash', 'card', ...(country === 'IN' ? ['upi'] : [])]);
  if (back.some((row) => !allowed.has(row.method)) || new Set(back.map((row) => row.method)).size !== back.length) {
    invalid('Invalid payment method');
  }
  if (total(back, (row) => row.amount) !== sum) invalid('The money back must add up to the refund');
  const paidBy = (method: string) => state.methods.find((row) => row.method === method)?.left ?? 0;
  const points = total(back.filter((row) => row.method === 'wallet'), (row) => row.amount);
  if (points > paidBy('wallet') || sum - points > moneyLeft(state.methods)) {
    throw new OrderInputError('That is more than what was paid this way', 409);
  }
  return { back, other: back.some((row) => row.method !== 'wallet' && row.amount > paidBy(row.method)) };
}

/** Records the refund. The same `client_request_id` again gives back the refund it made. */
export function createRefund(userId: string, body: any): { refund: FullRefund; stock_skipped: string[] } {
  const requestId: unknown = body?.client_request_id;
  if (typeof requestId !== 'string' || !/^[\w-]{1,64}$/.test(requestId)) invalid('Invalid request id');
  const reason = body.reason as RefundReason;
  if (!REFUND_REASONS.includes(reason)) invalid('A reason is required');
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : '';
  if (reason === 'other' && !note) invalid('A note is required for this reason');

  return withTxn(() => {
    const db = getDatabase();
    const sent = db.prepare('SELECT id, bill_id FROM refunds WHERE client_request_id = ?').get(requestId) as { id: number; bill_id: number } | undefined;
    if (sent) {
      if (sent.bill_id !== Number(body.bill_id)) throw new OrderInputError('This request id was already used', 409);
      return { refund: getRefund(sent.id), stock_skipped: [] };
    }

    const state = remaining(body.bill_id);
    const { bill } = state;
    const settings = getAllSettings();
    const country = settings.country || 'IN';
    const chosen = chosenLines(state, body.lines);
    const empties = state.lines.every((line) => line.left === (chosen.find((entry) => entry.line === line)?.amount ?? 0));
    const sum = refundTotal({ sum: total(chosen, (entry) => entry.amount), billLeft: state.left, empties, step: state.step });
    if (sum <= 0) throw new OrderInputError('There is nothing left to refund', 409);
    const { back, other } = moneyBack(state, body.back, sum, country);

    const tips = body.return_tip === true ? state.methods.filter((row) => row.tip > 0) : [];
    if (tips.length && db.prepare('SELECT 1 FROM tip_entries WHERE bill_id = ? AND payout_id IS NOT NULL').get(bill.id)) {
      throw new OrderInputError('The tip has already been paid out', 409);
    }
    // Another method and returning a tip are the owner's to allow.
    const approvedBy = approve(userId, { permission: other || tips.length ? 'refunds.other-method' : 'refunds.create' }, body.approval as Approval | undefined);

    const taxable = total(chosen, (entry) => entry.amount - entry.taxAmount);
    const taxAmount = total(chosen, (entry) => entry.taxAmount);
    const breakdown = new Map<string, TaxPart>();
    for (const part of chosen.flatMap((entry) => entry.tax)) {
      const known = breakdown.get(partKey(part));
      breakdown.set(partKey(part), { ...part, amount: part.amount + (known?.amount ?? 0) });
    }
    const inMoney = (parts: TaxPart[]) => JSON.stringify(parts.map((part) => ({ ...part, amount: money(part.amount) })));

    const client = bill.customer_id
      ? db.prepare('SELECT name, gstin FROM customers WHERE id = ?').get(bill.customer_id) as { name: string; gstin: string | null } | undefined
      : undefined;
    const document: RefundDocument = {
      ...documentKind(bill),
      seller: {
        name: settings.business_name || '', address: settings.business_address || '',
        phone: settings.business_phone || '', tax_id: settings.gstin || '',
      },
      client: client ?? null,
      original: { number: bill.bill_number, date: bill.created_at },
      tip: money(total(tips, (row) => row.tip)),
    };
    const id = Number(db.prepare(`INSERT INTO refunds (number, bill_id, order_id, business_date, at, user_id, approved_by, reason, note,
        subtotal, tax_amount, tax_breakdown, round_off, total, tax_adjustable, document, client_request_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      nextNumber(), bill.id, bill.order_id, storeContext().today, now(), userId, approvedBy, reason, note || null,
      money(taxable), money(taxAmount), inMoney([...breakdown.values()]), money(sum - taxable - taxAmount), money(sum),
      taxAdjustable(country, bill) ? 1 : 0, JSON.stringify(document), requestId,
    ).lastInsertRowid);

    const skipped: string[] = [];
    const insert = db.prepare(`INSERT INTO refund_lines (refund_id, order_item_id, quantity, amount, taxable, tax_amount, tax_breakdown, restocked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const { line, quantity, amount, restock, tax, taxAmount: lineTax } of chosen) {
      const { item } = line;
      const gone = !item.kind || !!item.deleted_at;
      if (restock && gone) skipped.push(item.product_name);
      const restocked = restock && !gone && !!item.track_inventory;
      if (restocked) returnStock(item.product_id, quantity);
      insert.run(id, line.id, quantity, money(amount), money(amount - lineTax), money(lineTax), inMoney(tax), restocked ? 1 : 0);
    }

    const methods = new Set([...back, ...tips].map((row) => row.method));
    for (const method of methods) {
      const amount = back.find((row) => row.method === method)?.amount ?? 0;
      const tip = tips.find((row) => row.method === method)?.tip ?? 0;
      addPayment({ billId: bill.id, refundId: id, kind: 'refund', method, amount: -money(amount), tip: -money(tip), userId });
    }
    audit({
      userId, action: 'refund.created', entity: 'refund', entityId: id, amount: money(sum), reason: note || reason, approvedBy,
      after: { bill: bill.bill_number, methods: [...methods] },
    });
    onRefund(id);
    return { refund: getRefund(id), stock_skipped: skipped };
  });
}
