/** Commission, tips and payouts (docs/design/money.md 6 and 7): what `/api/pay` sends. */
import type { CommissionBase, CommissionEntry, CommissionRule, Payout } from './money-types';

export const PAYOUT_METHODS = ['cash', 'card', 'upi', 'other'] as const;
export type PayoutMethod = (typeof PAYOUT_METHODS)[number];

export interface PayPerson {
  id: string;
  name: string;
  is_active: boolean;
}

export interface Share {
  staff_id: string;
  /** Percent. */
  share: number;
}

/** `GET /pay/orders/:orderId/staff`. */
export interface TicketStaff {
  people: PayPerson[];
  items: { order_item_id: number; shares: Share[] }[];
}

/** `GET /pay/bills/:billId/tips`. */
export interface BillTips {
  total: number;
  /** Part of it is paid out, so the split stays. */
  locked: boolean;
  shares: { staff_id: string; amount: number }[];
  people: PayPerson[];
}

/** What a person is owed. */
export interface PayDue {
  commission: number;
  tips: number;
  adjustments: number;
  total: number;
}

export interface PayRow {
  staff_id: string;
  name: string;
  services_base: number;
  product_base: number;
  commission: number;
  tips: number;
  adjustments: number;
  /** Everything not yet paid up to the end date, also from before the start date. */
  due: number;
}

export interface PayReport {
  from: string;
  to: string;
  rows: PayRow[];
  /** Paid lines of the period that name nobody. */
  nobody: { count: number; amount: number };
}

export interface PayDetails {
  from: string;
  to: string;
  name: string;
  due: PayDue;
  lines: (Pick<CommissionEntry, 'id' | 'business_date' | 'share' | 'base' | 'rule_kind' | 'rule_value' | 'amount'> & {
    bill_number: string | null;
    item_name: string | null;
    refund: boolean;
    paid: boolean;
  })[];
  adjustments: { id: number; business_date: string; amount: number; reason: string | null; paid: boolean }[];
  tips: { id: number; business_date: string; bill_number: string | null; method: string; amount: number; paid: boolean }[];
  payouts: Payout[];
}

export interface PayRules {
  rules: CommissionRule[];
  base: CommissionBase;
  people: PayPerson[];
  categories: { id: string; name: string }[];
  products: { id: string; name: string }[];
}

/** `GET /pay/tips`: tips not yet paid out. */
export interface UnpaidTips {
  rows: { staff_id: string; name: string; amount: number }[];
}
