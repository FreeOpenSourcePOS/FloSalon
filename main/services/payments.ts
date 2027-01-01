/**
 * Money from clients (docs/design/money.md 1): every payment, tip and correction is a row of `payments`,
 * written with its bill. `bills.payment_details` is still kept for receipts and reports.
 */
import type { Payment, PaymentKind } from '../../shared/money-types';
import { PACKAGE_METHOD, VOUCHER_METHOD } from '../../shared/prepaid-types';
import { getDatabase, now, withTxn } from '../db';
import { audit } from './audit';
import { writeTips } from './commission';
import { earningBase, pointsEarned, redeemPoints, reearnPoints, undoRedeem } from './loyalty';
import { completeOrder, fromMinorUnits, OrderInputError, recalculateOrder, toMinorUnits } from './order-totals';
import { addEntry, balance, prepaidPaid, spendable,undoVoucherPayment, voucherBase, voucherByCode, type HoldingRow } from './prepaid';
import { coverWithVoucher, orderPackagePaid } from './prepaid-ticket';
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

/** The only place a row is made. Call inside the transaction that changes the bill. Returns its id. */
export function addPayment(row: NewPayment): number {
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
  return Number(lastInsertRowid);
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

/** A salon's own method cannot take these names, and the package row is only ever written by payBill itself. */
function refuseKept(method: string): void {
  if (method !== VOUCHER_METHOD && /^\s*prepaid_/i.test(method)) throw new OrderInputError('This payment method name is kept for packages and vouchers');
}

/** What of a bill has been paid by a method, less corrections and not counting refunds. Minor units. */
const paidBy = (billId: number, method: string): number => toMinorUnits((getDatabase()
  .prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE bill_id = ? AND method = ? AND kind != 'refund'")
  .get(billId, method) as { n: number }).n);

/** What the lines of a bill that sell something prepaid come to; with `kind`, only those. Minor units. */
const prepaidSales = (orderId: number, kind: string | null = null): number => toMinorUnits((getDatabase()
  .prepare(`SELECT COALESCE(SUM(i.total), 0) AS n FROM order_items i JOIN products p ON p.id = i.product_id
    WHERE i.order_id = ? AND i.status != 'cancelled' AND p.sells IS NOT NULL AND p.sells = COALESCE(?, p.sells)`)
  .get(orderId, kind) as { n: number }).n);

/** Points buy nothing prepaid, and a voucher buys no voucher. `amount` would be on top of what was paid so. */
function refuseBuying(bill: any, method: string, amount: number): void {
  if (method !== 'wallet' && method !== VOUCHER_METHOD) return;
  const sales = prepaidSales(bill.order_id, method === 'wallet' ? null : 'voucher');
  const allowed = Math.max(0, toMinorUnits(bill.total) - sales - paidBy(bill.id, method));
  if (sales && amount > allowed) {
    throw new OrderInputError(method === 'wallet' ? 'Points cannot buy a package, membership or voucher' : 'A voucher cannot buy a voucher',
      400, { balance: fromMinorUnits(allowed) });
  }
}

/** Writes that a voucher paid `amount` with the payment row `paymentId`. */
function spendVoucher(row: HoldingRow, paymentId: number, billId: number, amount: number, userId: string, date?: string): void {
  addEntry({
    prepaidId: row.id, reason: 'used', amount: -amount, base: -voucherBase(row, amount), billId, userId, date,
    requestId: `payment:${paymentId}`,
  });
}

/** What the voucher of `code` holds, checked for paying `amount`. */
function voucherFor(userId: string, code: unknown, amount?: number): { row: HoldingRow; left: number } {
  const row = voucherByCode(userId, code);
  const left = spendable(row);
  if (amount !== undefined && amount > left) {
    throw new OrderInputError('That is more than what is left on the voucher', 409, { code: 'not_enough', balance: fromMinorUnits(left) });
  }
  return { row, left };
}

/**
 * Takes a payment. Cash handed over settles the bill first, then the tip, and the rest is change; with another
 * method `amount` settles the bill and the tip comes on top.
 */
export function payBill(billId: unknown, userId: string, body: any): { bill: any; change?: number; points_earned?: number; voucher_left?: number } {
  const { method, amount, transaction_id, notes } = body;
  if (!isMethod(method)) throw new OrderInputError('Payment method is required');
  refuseKept(method);

  return withTxn(() => {
    let bill = billOf(billId);
    const request = earlierTry(body.client_request_id, bill.id, 'payment');
    const cash = method === 'cash';
    const voucherPay = method === VOUCHER_METHOD;
    const tip = units(body.tip, 0);
    if (!(tip >= 0)) throw new OrderInputError('Tip must be zero or more');

    if (request.row) {
      const taken = toMinorUnits(request.row.amount) + toMinorUnits(request.row.tip);
      return { bill, ...(cash ? { change: fromMinorUnits(Math.max(0, units(amount, taken) - taken)) } : {}) };
    }
    // A voucher taxed at its sale leaves no payment row; its first entry marks the request instead.
    if (voucherPay && request.id && getDatabase().prepare(`SELECT 1 FROM prepaid_entries e JOIN order_items i ON i.id = e.order_item_id
        WHERE e.client_request_id = ? AND i.order_id = ?`).get(`pay:${request.id}`, bill.order_id)) {
      return { bill };
    }
    if (bill.payment_status === 'paid') throw new OrderInputError('Bill is already paid');
    const order = getDatabase().prepare('SELECT status FROM orders WHERE id = ?').get(bill.order_id) as { status: string } | undefined;
    if (order?.status === 'cancelled') throw new OrderInputError('This order is cancelled', 409);
    if (tip > 0 && method === 'wallet') throw new OrderInputError('A tip cannot be paid with points');
    if (tip > 0 && voucherPay) throw new OrderInputError('A tip cannot be paid with a voucher');

    const outstanding = Math.max(0, toMinorUnits(bill.total) - toMinorUnits(bill.paid_amount || 0));
    // What a package pays of lines taxed when used; its row is written with the payment that settles the rest.
    const fromPackage = Math.max(0, Math.min(outstanding, orderPackagePaid(bill.order_id) - paidBy(bill.id, PACKAGE_METHOD)));
    const due = outstanding - fromPackage;
    const omitted = amount === undefined || amount === null || amount === '';

    const voucher = voucherPay ? voucherFor(userId, body.code, omitted ? undefined : units(amount, 0)) : null;
    if (voucher?.row.tax_at === 'sale') {
      const asked = units(amount, voucher.left);
      if (!(asked > 0)) throw new OrderInputError('Payment amount must be more than zero');
      // Already taxed, so it comes off the lines and the bill gets smaller.
      coverWithVoucher(bill, voucher.row, asked, due, userId, request.id);
      recalculateOrder(bill.order_id);
      bill = billOf(bill.id);
      if (bill.payment_status !== 'paid' && toMinorUnits(bill.total) <= toMinorUnits(bill.paid_amount || 0)) {
        getDatabase().prepare("UPDATE bills SET payment_status = 'paid', balance = 0, paid_at = ? WHERE id = ?").run(now(), bill.id);
        completeOrder(bill.order_id);
      }
      bill = billOf(bill.id);
      return {
        bill, voucher_left: fromMinorUnits(balance(voucher.row.id).amount),
        ...(bill.payment_status === 'paid' ? { points_earned: pointsEarned(bill.id) } : {}),
      };
    }

    const tendered = units(amount, voucher ? Math.min(voucher.left, due) : due + (cash ? tip : 0));
    if (!(tendered >= 0) || (!omitted && tendered === 0 && due > 0) || (voucher && tendered === 0)) {
      throw new OrderInputError('Payment amount must be more than zero');
    }
    if (tendered > due && !cash) {
      throw new OrderInputError('Payment is more than the outstanding balance', 400, { balance: fromMinorUnits(due) });
    }
    // Only what settles the bill is a sale.
    const applied = Math.min(tendered, due);
    const tipped = cash ? Math.min(tip, tendered - applied) : tip;
    const paid = fromMinorUnits(applied);
    const status = applied === due ? 'paid' : 'partial';
    const settled = applied + (status === 'paid' ? fromPackage : 0);

    refuseBuying(bill, method, applied);
    if (method === 'wallet') redeemPoints(bill.customer_id, bill.id, paid);
    const at = now();
    const packaged = status === 'paid' && fromPackage ? [{ method: PACKAGE_METHOD, amount: fromMinorUnits(fromPackage), timestamp: at }] : [];
    const details = [...detailsOf(bill), ...packaged,
      { method, amount: paid, transaction_id, notes, timestamp: at, ...(tipped ? { tip: fromMinorUnits(tipped) } : {}) }];
    getDatabase().prepare(`UPDATE bills SET paid_amount = ?, balance = ?, payment_status = ?, payment_details = ?,
        paid_at = CASE WHEN ? = 'paid' THEN ? ELSE paid_at END, updated_at = ? WHERE id = ?`)
      .run(fromMinorUnits(toMinorUnits(bill.paid_amount || 0) + settled), fromMinorUnits(outstanding - settled), status,
        JSON.stringify(details), status, at, at, bill.id);
    // Before the tip is split, which goes by what the sessions are worth.
    if (status === 'paid') prepaidPaid(bill.id);
    for (const row of packaged) addPayment({ billId: bill.id, kind: 'payment', method: row.method, amount: row.amount, userId });
    const paymentId = addPayment({
      billId: bill.id, kind: 'payment', method, amount: paid, tip: fromMinorUnits(tipped), tipShares: body.tip_shares, userId,
      transactionId: transaction_id, note: notes, clientRequestId: request.id,
    });
    if (voucher) spendVoucher(voucher.row, paymentId, bill.id, applied, userId);
    // After the rows, so that what follows from a paid bill can read every payment.
    if (status === 'paid') completeOrder(bill.order_id);

    return {
      bill: billOf(bill.id), ...(cash ? { change: fromMinorUnits(tendered - applied - tipped) } : {}),
      ...(voucher ? { voucher_left: fromMinorUnits(balance(voucher.row.id).amount) } : {}),
      ...(status === 'paid' ? { points_earned: pointsEarned(bill.id) } : {}),
    };
  });
}

/** A tip given after the bill was paid. Not a sale, so the bill stays as it is. */
export function addTip(billId: unknown, userId: string, body: any): { bill: any } {
  const { method } = body;
  if (!isMethod(method)) throw new OrderInputError('Payment method is required');
  if (method === 'wallet') throw new OrderInputError('A tip cannot be paid with points');
  if (method === VOUCHER_METHOD) throw new OrderInputError('A tip cannot be paid with a voucher');
  refuseKept(method);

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
  if (!remove) refuseKept(method);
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
    if (method === VOUCHER_METHOD && row.tip > 0) throw new OrderInputError('A tip cannot be paid with a voucher');
    if (row.method === PACKAGE_METHOD) throw new OrderInputError('A package payment cannot be changed', 409);
    if (method === row.method) throw new OrderInputError('Choose another payment method');
    if (remove && bill.payment_status === 'paid') throw new OrderInputError('A paid bill needs a refund instead', 409);
    // What was refunded by a method cannot be moved or removed.
    const net = getDatabase().prepare('SELECT SUM(amount) AS amount, SUM(tip) AS tip FROM payments WHERE bill_id = ? AND method = ?')
      .get(bill.id, row.method) as { amount: number; tip: number };
    if (toMinorUnits(net.amount) < toMinorUnits(row.amount) || toMinorUnits(net.tip) < toMinorUnits(row.tip)) {
      throw new OrderInputError('This payment has been refunded', 409);
    }

    // The voucher paid instead is checked first, as the one it replaces may be the same.
    if (method) refuseBuying(bill, method, toMinorUnits(row.amount));
    const points = row.method === 'wallet' || method === 'wallet';
    const earnedOn = points ? earningBase(bill.id) : 0;
    if (row.method === 'wallet') undoRedeem(bill.id, row.amount);
    if (method === 'wallet') redeemPoints(bill.customer_id, bill.id, row.amount);
    if (row.method === VOUCHER_METHOD) undoVoucherPayment(row.id, userId, reason);
    const shared = { billId: bill.id, kind: 'correction' as const, userId, note: reason, day: row };
    addPayment({ ...shared, method: row.method, amount: -row.amount, tip: -row.tip, clientRequestId: `correct:${row.id}` });
    const instead = method ? addPayment({ ...shared, method, amount: row.amount, tip: row.tip, clientRequestId: `instead:${row.id}` }) : 0;
    if (method === VOUCHER_METHOD) {
      const { row: voucher } = voucherFor(userId, body.code, toMinorUnits(row.amount));
      if (voucher.tax_at === 'sale') throw new OrderInputError('This voucher has to be used before the bill is paid', 409);
      spendVoucher(voucher, instead, bill.id, toMinorUnits(row.amount), userId, row.business_date);
    }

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
