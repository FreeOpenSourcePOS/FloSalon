/** What follows from a bill being paid or refunded. Call inside the transaction that does it. */
import { reverseCommission, writeCommission } from './commission';
import { earnPoints, returnPoints } from './loyalty';
import { prepaidPaid } from './prepaid';

export function onBillPaid(billId: number): void {
  // First, as commission reads what the sessions used are worth.
  prepaidPaid(billId);
  earnPoints(billId);
  writeCommission(billId);
}

export function onRefund(refundId: number): void {
  returnPoints(refundId);
  reverseCommission(refundId);
}
