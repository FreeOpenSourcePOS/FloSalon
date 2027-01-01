/** What prepaid did to a bill or a refund, as the receipt and the credit note print it. */
import type { PrepaidKind } from '../../shared/prepaid-types';
import { getDatabase } from '../db';
import { balance, current, findHolding } from '../services/prepaid';
import { fromMinorUnits } from '../services/order-totals';

export interface VoucherMark {
  /** Only its last four characters are ever printed on these. */
  last4: string;
  /** What is on it now. */
  left: number;
}

export interface PrepaidOnBill {
  vouchers: VoucherMark[];
  /** By order item: what a session took off the line, and what a voucher did. */
  covers: Record<number, { kind: PrepaidKind; session: number; voucher: number }>;
}

export interface PrepaidOnRefund {
  vouchers: VoucherMark[];
  sessions: number;
}

const marks = (ids: string[]): VoucherMark[] => [...new Set(ids.map((id) => current(id).id))].map((id) => ({
  last4: current(id).code!.slice(-4), left: fromMinorUnits(balance(id).amount),
}));

export function prepaidOnBill(billId: number, orderId: number, items: any[]): PrepaidOnBill {
  // Without what refunds put back: the receipt tells of the sale.
  const spent = getDatabase().prepare(`SELECT e.prepaid_id, e.order_item_id, -SUM(e.amount) AS amount
    FROM prepaid_entries e JOIN prepaid p ON p.id = e.prepaid_id
    WHERE p.kind = 'voucher' AND e.reason IN ('used', 'give_back') AND e.refund_id IS NULL
      AND (e.bill_id = ? OR e.order_item_id IN (SELECT id FROM order_items WHERE order_id = ?))
    GROUP BY e.prepaid_id, e.order_item_id HAVING ABS(SUM(e.amount)) > 0.0001`)
    .all(billId, orderId) as { prepaid_id: string; order_item_id: number | null; amount: number }[];

  const covers: PrepaidOnBill['covers'] = {};
  for (const item of items) {
    if (!(item.prepaid_cover > 0)) continue;
    const voucher = spent.filter((row) => row.order_item_id === item.id).reduce((sum, row) => sum + row.amount, 0);
    const session = item.prepaid_cover - voucher;
    covers[item.id] = { kind: findHolding(item.prepaid_id)?.kind ?? 'voucher', session: session > 0.0001 ? session : 0, voucher };
  }
  return { vouchers: marks(spent.map((row) => row.prepaid_id)), covers };
}

export function prepaidOnRefund(refundId: number): PrepaidOnRefund {
  const back = getDatabase().prepare(`SELECT e.prepaid_id, p.kind, SUM(e.sessions) AS sessions FROM prepaid_entries e
    JOIN prepaid p ON p.id = e.prepaid_id WHERE e.refund_id = ? AND e.reason = 'give_back' GROUP BY e.prepaid_id`)
    .all(refundId) as { prepaid_id: string; kind: PrepaidKind; sessions: number }[];
  return {
    vouchers: marks(back.filter((row) => row.kind === 'voucher').map((row) => row.prepaid_id)),
    sessions: back.reduce((sum, row) => sum + row.sessions, 0),
  };
}
