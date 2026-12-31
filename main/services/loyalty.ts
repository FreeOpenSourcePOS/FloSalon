/** Loyalty points (docs/design/money.md 2). Spending still works on money amounts, as before points. */
import { getDatabase, now } from '../db';
import { OrderInputError } from './order-totals';

/** Pays `amount` of a bill from the client's balance. Call inside the payment's transaction. */
export function redeemPoints(customerId: string | null, billId: number, amount: number): void {
  const db = getDatabase();
  if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId)) {
    throw new OrderInputError('Customer not found for wallet payment');
  }
  const sum = (where: string) => (db.prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM loyalty_ledger WHERE customer_id = ? AND ${where}`)
    .get(customerId) as { total: number }).total;
  const balance = Math.max(0, sum("type = 'credit' AND (expires_at IS NULL OR expires_at > datetime('now'))") - sum("type = 'debit'"));
  if (balance < amount) throw new OrderInputError('Insufficient wallet balance', 400, { balance });
  const { bill_number } = db.prepare('SELECT bill_number FROM bills WHERE id = ?').get(billId) as { bill_number: string };
  db.prepare(`INSERT INTO loyalty_ledger (customer_id, bill_id, type, amount, description, created_at, updated_at) VALUES (?, ?, 'debit', ?, ?, ?, ?)`)
    .run(customerId, billId, amount, `Payment for bill ${bill_number}`, now(), now());
}

/** A bill has been paid. Nothing is earned yet. */
export function earnPoints(_billId: number): void {}

/** A refund has been made. Nothing is taken or given back yet. */
export function returnPoints(_refundId: number): void {}
