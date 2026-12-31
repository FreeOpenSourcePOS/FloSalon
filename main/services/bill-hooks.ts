/** What follows from a bill being paid or refunded. Call inside the transaction that does it. */
import { reverseCommission, writeCommission } from './commission';
import { earnPoints, returnPoints } from './loyalty';

export function onBillPaid(billId: number): void {
  earnPoints(billId);
  writeCommission(billId);
}

export function onRefund(refundId: number): void {
  returnPoints(refundId);
  reverseCommission(refundId);
}
