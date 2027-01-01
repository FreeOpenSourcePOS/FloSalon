/**
 * Money from clients (docs/design/money.md 1): every payment, tip and correction is a row of `payments`,
 * written with its bill. `bills.payment_details` is still kept for receipts and reports.
 */
import type { Payment, PaymentKind } from '../../shared/money-types';
import { getDatabase, now, withTxn } from '../db';
import { audit } from './audit';
import { writeTips } from './commission';
import { earningBase, pointsEarned, redeemPoints, reearnPoints, undoRedeem } from './loyalty';
import { completeOrder, fromMinorUnits, OrderInputError, toMinorUnits } from './order-totals';
import { storeContext } from './store-context';

export interface NewPayment {
  billId: number;
  kind: PaymentKind;
  method: string;
  amount: number;
  tip?: number;
  /** Who the tip is for, as sent; else it is split by line value. */
  tipShares?: unknown;
  userId: string;
  transactionId?: unknown;
  note?: unknown;
  clientRequestId?: string | null;
  refundId?: number | null;
  /** Set by a correction, which belongs to the day of the payment it corrects. Else today and the open day. */
  day?: Pick<Payment, 'business_date' | 'cash_day_id'>;
}

/** The only place a row is made. Call inside the transaction that changes the bill. */
export function addPayment(row: NewPayment): void {
  const db = getDatabase();
  const day = row.day ?? {
    business_date: storeContext().today,
    cash_day_id: (db.prepare("SELECT id FROM cash_days WHERE drawer_id = 'main' AND status = 'open'").get() as { id: number } | undefined)?.id ?? null,
  };
  const { lastInsertRowid } = db.prepare(`INSERT INTO payments
      (bill_id, refund_id, kind, method, amount, tip, at, business_date, user_id, cash_day_id, transaction_id, note, client_request_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    row.billId, row.refundId ?? null, row.kind, row.method, row.amount, row.tip ?? 0, now(), day.business_date, row.userId, day.cash_day_id,
    row.transactionId ? String(row.transactionId) : null, row.note ? String(row.note) : null, row.clientRequestId ?? null,
  );
  writeTips({
    paymentId: Number(lastInsertRowid), billId: row.billId, method: row.method, tip: row.tip ?? 0, businessDate: day.business_date,
    requestId: row.clientRequestId ?? null, shares: row.tipShares,
  });
}

function billOf(billId: unknown): any {
  const bill = getDatabase().prepare('SELECT * FROM bills WHERE id = ?').get(billId);
  if (!bill) throw new OrderInputError('Bill not found', 404);
  return bill;
}

const byRequest = (id: string) => getDatabase().prepare('SELECT * FROM payments WHERE client_request_id = ?').get(id) as Payment | undefined;

/** The row an earlier try of this same request wrote, if it got through. */
function earlierTry(requestId: unknown, billId: number, kind: PaymentKind): { id: string | null; row?: Payment } {
  if (requestId === undefined || requestId === null) return { id: null };
  // No colon: corrections use such ids for themselves.
  if (typeof requestId !== 'string' || !/^[\w-]{1,64}$/.test(requestId)) throw new OrderInputError('Invalid request id');
  const row = byRequest(requestId);
  if (row && (row.bill_id !== billId || row.kind !== kind)) throw new OrderInputError('This request id was already used', 409);
  return { id: requestId, row };
}

/** A sum from a request in minor units; `fallback` when it is left out, NaN when it is not a sum. */
function units(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  return ['number', 'string'].includes(typeof value) && Number.isFinite(Number(value)) ? toMinorUnits(Number(value)) : NaN;
}

function detailsOf(bill: any): any[] {
  if (!bill.payment_details) return [];
  try { const parsed = JSON.parse(bill.payment_details); return Array.isArray(parsed) ? parsed : [parsed]; } catch { return []; }
}

const isMethod = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= 40;

/**
 * Takes a payment. Cash handed over settles the bill first, then the tip, and the rest is change; with another
 * method `amount` settles the bill and the tip comes on top.
 */
export function payBill(billId: unknown, userId: string, body: any): { bill: any; change?: number; points_earned?: number } {
  const { method, amount, transaction_id, notes } = body;
  if (!isMethod(method)) throw new OrderInputError('Payment method is required');

  return withTxn(() => {
    const bill = billOf(billId);
    const request = earlierTry(body.client_request_id, bill.id, 'payment');
    const cash = method === 'cash';
    const tip = units(body.tip, 0);
    if (!(tip >= 0)) throw new OrderInputError('Tip must be zero or more');

    if (request.row) {
      const taken = toMinorUnits(request.row.amount) + toMinorUnits(request.row.tip);
      return { bill, ...(cash ? { change: fromMinorUnits(Math.max(0, units(amount, taken) - taken)) } : {}) };
    }
    if (bill.payment_status === 'paid') throw new OrderInputError('Bill is already paid');
    const order = getDatabase().prepare('SELECT status FROM orders WHERE id = ?').get(bill.order_id) as { status: string } | undefined;
    if (order?.status === 'cancelled') throw new OrderInputError('This order is cancelled', 409);
    if (tip > 0 && method === 'wallet') throw new OrderInputError('A tip cannot be paid with points');

    const outstanding = Math.max(0, toMinorUnits(bill.total) - toMinorUnits(bill.paid_amount || 0));
    const omitted = amount === undefined || amount === null || amount === '';
    const tendered = units(amount, outstanding + (cash ? tip : 0));
    if (!(tendered >= 0) || (!omitted && tendered === 0 && outstanding > 0)) throw new OrderInputError('Payment amount must be more than zero');
    if (tendered > outstanding && !cash) {
      throw new OrderInputError('Payment is more than the outstanding balance', 400, { balance: fromMinorUnits(outstanding) });
    }
    // Only what settles the bill is a sale.
    const applied = Math.min(tendered, outstanding);
    const tipped = cash ? Math.min(tip, tendered - applied) : tip;
    const paid = fromMinorUnits(applied);
    const status = applied === outstanding ? 'paid' : 'partial';

    if (method === 'wallet') redeemPoints(bill.customer_id, bill.id, paid);
    const at = now();
    const details = [...detailsOf(bill), { method, amount: paid, transaction_id, notes, timestamp: at, ...(tipped ? { tip: fromMinorUnits(tipped) } : {}) }];
    getDatabase().prepare(`UPDATE bills SET paid_amount = ?, balance = ?, payment_status = ?, payment_details = ?,
        paid_at = CASE WHEN ? = 'paid' THEN ? ELSE paid_at END, updated_at = ? WHERE id = ?`)
      .run(fromMinorUnits(toMinorUnits(bill.paid_amount || 0) + applied), fromMinorUnits(outstanding - applied), status,
        JSON.stringify(details), status, at, at, bill.id);
    addPayment({
      billId: bill.id, kind: 'payment', method, amount: paid, tip: fromMinorUnits(tipped), tipShares: body.tip_shares, userId,
      transactionId: transaction_id, note: notes, clientRequestId: request.id,
    });
    // After the row, so that what follows from a paid bill can read every payment.
    if (status === 'paid') completeOrder(bill.order_id);

    return {
      bill: billOf(bill.id), ...(cash ? { change: fromMinorUnits(tendered - applied - tipped) } : {}),
      ...(status === 'paid' ? { points_earned: pointsEarned(bill.id) } : {}),
    };
  });
}

/** A tip given after the bill was paid. Not a sale, so the bill stays as it is. */
export function addTip(billId: unknown, userId: string, body: any): { bill: any } {
  const { method } = body;
  if (!isMethod(method)) throw new OrderInputError('Payment method is required');
  if (method === 'wallet') throw new OrderInputError('A tip cannot be paid with points');

  return withTxn(() => {
    const bill = billOf(billId);
    const request = earlierTry(body.client_request_id, bill.id, 'tip');
    if (request.row) return { bill };
    const tip = units(body.tip, 0);
    if (!(tip > 0)) throw new OrderInputError('Tip must be more than zero');
    if (bill.payment_status !== 'paid') throw new OrderInputError('A tip can be added once the bill is paid', 409);
    const amount = fromMinorUnits(tip);
    addPayment({ billId: bill.id, kind: 'tip', method, amount: 0, tip: amount, tipShares: body.tip_shares, userId, clientRequestId: request.id });
    audit({ userId, action: 'tip.added', entity: 'bill', entityId: bill.id, amount, after: { method } });
    return { bill };
  });
}

/** Rows are never changed; `correct:<id>` marks the one that takes a row back, `instead:<id>` its replacement. */
export function billPayments(billId: unknown): (Payment & { stands: boolean })[] {
  const rows = getDatabase().prepare('SELECT * FROM payments WHERE bill_id = ? ORDER BY id').all(billOf(billId).id) as Payment[];
  const takenBack = new Set(rows.map((row) => row.client_request_id));
  return rows.map((row) => ({ ...row, stands: row.kind !== 'refund' && row.amount + row.tip > 0 && !takenBack.has(`correct:${row.id}`) }));
}

/** The wrong method was chosen, or with `remove` a payment on a part-paid bill never happened. */
export function correctPayment(billId: unknown, paymentId: unknown, userId: string, body: any): { bill: any } {
  const remove = body.remove === true;
  const method = remove ? null : body.method;
  if (!remove && !isMethod(method)) throw new OrderInputError('Payment method is required');
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
  if (!reason) throw new OrderInputError('A reason is required');

  return withTxn(() => {
    const bill = billOf(billId);
    const row = billPayments(bill.id).find((entry) => entry.id === Number(paymentId));
    if (!row) throw new OrderInputError('Payment not found', 404);
    if (byRequest(`correct:${row.id}`)) {
      // The same correction sent again.
      if ((byRequest(`instead:${row.id}`)?.method ?? null) === method) return { bill };
      throw new OrderInputError('This payment has already been corrected', 409);
    }
    if (!row.stands) throw new OrderInputError('This payment cannot be corrected');
    if (method === 'wallet' && row.tip > 0) throw new OrderInputError('A tip cannot be paid with points');
    if (method === row.method) throw new OrderInputError('Choose another payment method');
    if (remove && bill.payment_status === 'paid') throw new OrderInputError('A paid bill needs a refund instead', 409);
    // What was refunded by a method cannot be moved or removed.
    const net = getDatabase().prepare('SELECT SUM(amount) AS amount, SUM(tip) AS tip FROM payments WHERE bill_id = ? AND method = ?')
      .get(bill.id, row.method) as { amount: number; tip: number };
    if (toMinorUnits(net.amount) < toMinorUnits(row.amount) || toMinorUnits(net.tip) < toMinorUnits(row.tip)) {
      throw new OrderInputError('This payment has been refunded', 409);
    }

    const points = row.method === 'wallet' || method === 'wallet';
    const earnedOn = points ? earningBase(bill.id) : 0;
    if (row.method === 'wallet') undoRedeem(bill.id, row.amount);
    if (method === 'wallet') redeemPoints(bill.customer_id, bill.id, row.amount);
    const shared = { billId: bill.id, kind: 'correction' as const, userId, note: reason, day: row };
    addPayment({ ...shared, method: row.method, amount: -row.amount, tip: -row.tip, clientRequestId: `correct:${row.id}` });
    if (method) addPayment({ ...shared, method, amount: row.amount, tip: row.tip, clientRequestId: `instead:${row.id}` });

    if (points) reearnPoints(bill.id, earnedOn);

    const details = detailsOf(bill);
    const index = details.findIndex((entry) => entry?.method === row.method && toMinorUnits(Number(entry.amount) || 0) === toMinorUnits(row.amount));
    // A tip given afterwards has no entry of its own.
    if (index >= 0 && row.kind !== 'tip') {
      if (method) details[index] = { ...details[index], method };
      else details.splice(index, 1);
    }
    const paid = toMinorUnits(bill.paid_amount || 0) - (remove ? toMinorUnits(row.amount) : 0);
    const status = !remove ? bill.payment_status : paid > 0 ? 'partial' : 'unpaid';
    getDatabase().prepare('UPDATE bills SET paid_amount = ?, balance = ?, payment_status = ?, payment_details = ?, updated_at = ? WHERE id = ?')
      .run(fromMinorUnits(paid), fromMinorUnits(Math.max(0, toMinorUnits(bill.total) - paid)), status, JSON.stringify(details), now(), bill.id);
    audit({
      userId, action: remove ? 'payment.removed' : 'payment.corrected', entity: 'bill', entityId: bill.id,
      amount: fromMinorUnits(toMinorUnits(row.amount) + toMinorUnits(row.tip)), reason,
      before: { method: row.method }, after: method ? { method } : undefined,
    });
    return { bill: billOf(bill.id) };
  });
}
