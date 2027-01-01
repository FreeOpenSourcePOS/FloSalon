/** Money and trust (docs/design/money.md): the rows and values the API, the database and the screens share. */

export const PAYMENT_KINDS = ['payment', 'tip', 'refund', 'correction'] as const;
export const POINT_REASONS = ['earn', 'redeem', 'expire', 'take_back', 'give_back', 'adjust', 'opening'] as const;
export const CASH_DAY_STATUSES = ['open', 'closed'] as const;
export const CASH_MOVEMENT_KINDS = ['in', 'out', 'expense', 'payout'] as const;
/** Built in and translated on screen; the owner adds more by name. */
export const EXPENSE_CATEGORY_KEYS = ['supplies', 'rent', 'utilities', 'salary', 'cleaning', 'refreshments', 'other'] as const;
export const REFUND_REASONS = ['not_satisfied', 'wrong_entry', 'product_returned', 'double_charge', 'other'] as const;
export const COMMISSION_TARGETS = ['item', 'category', 'services', 'products'] as const;
export const COMMISSION_KINDS = ['percent', 'fixed'] as const;
export const COMMISSION_BASES = ['after_discount', 'before_discount'] as const;

/** Every action of the activity log. Each needs an `audit.did.*` text. */
export const AUDIT_ACTIONS = [
  'discount.set', 'discount_limits.change', 'price.changed', 'price.catalogue', 'price.addon',
  'payment.corrected', 'payment.removed', 'refund.created', 'tip.added', 'tip.split', 'points.adjusted', 'points.checked',
  'ticket.cancelled', 'line.cancelled', 'line.restored',
  'cash.opened', 'cash.closed', 'cash.reopened', 'cash.in', 'cash.out', 'cash.expense', 'cash.voided',
  'commission.base', 'commission.rule', 'commission.rule_removed', 'pay.adjusted', 'pay.payout', 'pay.payout_cancelled',
  'approval.wrong_pin', 'staff.added', 'staff.changed', 'staff.deleted', 'staff.left', 'staff.returned',
  'signin.given', 'signin.changed', 'signin.removed', 'signin.failed', 'password.changed', 'password.recovered', 'recovery_pin.set',
  'settings.tax', 'settings.loyalty', 'tax.pack', 'network.access', 'phone.paired', 'phone.revoked',
  'database.export', 'database.import', 'database.backup', 'database.download', 'database.restore',
  'plan.saved', 'prepaid.extended', 'prepaid.adjusted', 'prepaid.given_back', 'prepaid.cancelled', 'prepaid.refunded', 'prepaid.reissued',
  'prepaid.checked', 'prepaid.tax_changed',
  'stock.used', 'stock.damaged', 'stock.adjusted', 'stock.purchase_undone', 'stock.counted',
  'health.saved', 'health.withdrawn', 'patch_test.recorded', 'patch_test.skipped', 'client.merged', 'client.erased',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** `cash_day_id` of payments from before day opening existed, so that no day picks them up. */
export const BEFORE_CASH_DAYS = 'before';

export type PaymentKind = (typeof PAYMENT_KINDS)[number];
export type PointReason = (typeof POINT_REASONS)[number];
export type CashDayStatus = (typeof CASH_DAY_STATUSES)[number];
export type CashMovementKind = (typeof CASH_MOVEMENT_KINDS)[number];
export type RefundReason = (typeof REFUND_REASONS)[number];
export type CommissionTarget = (typeof COMMISSION_TARGETS)[number];
export type CommissionKind = (typeof COMMISSION_KINDS)[number];
export type CommissionBase = (typeof COMMISSION_BASES)[number];

/** Percent of list value each role may take off; the owner has no limit. Setting `discount_limits`. */
export const DEFAULT_DISCOUNT_LIMITS = { manager: 100, cashier: 10, stylist: 0, assistant: 0, accountant: 0 };
export type DiscountLimits = typeof DEFAULT_DISCOUNT_LIMITS;

/** What the desk sends when a manager or owner approves with their PIN. */
export interface Approval {
  approver_id: string;
  pin: string;
}

export interface Approver {
  id: string;
  name: string;
  role: 'owner' | 'manager';
  has_pin: boolean;
}

/** What one order line came to, after line and bill discounts. `base` is `net - tax`. */
export interface LineMoney {
  order_item_id: number;
  net: number;
  tax: number;
  base: number;
}

export interface Payment {
  id: number;
  bill_id: number;
  refund_id: number | null;
  kind: PaymentKind;
  method: string;
  amount: number;
  tip: number;
  at: string;
  business_date: string;
  user_id: string | null;
  cash_day_id: number | typeof BEFORE_CASH_DAYS | null;
  transaction_id: string | null;
  note: string | null;
  client_request_id: string | null;
}

export interface PointEntry {
  id: number;
  customer_id: string;
  bill_id: number | null;
  refund_id: number | null;
  points: number;
  reason: PointReason | null;
  expires_at: string | null;
  created_at: string;
  created_by: string | null;
}

export interface CashDay {
  id: number;
  drawer_id: string;
  number: number;
  business_date: string;
  status: CashDayStatus;
  opened_at: string;
  opened_by: string;
  opening_float: number;
  closed_at: string | null;
  closed_by: string | null;
  left_in_drawer: number | null;
  /** JSON. */
  counted: string | null;
  difference_reason: string | null;
  version: number;
}

export interface CashDayReport {
  cash_day_id: number;
  revision: number;
  /** JSON. */
  report: string;
  created_at: string;
  created_by: string;
  reopen_reason: string | null;
}

export interface CashMovement {
  id: number;
  cash_day_id: number | null;
  kind: CashMovementKind;
  method: string;
  amount: number;
  category_id: number | null;
  note: string | null;
  payout_id: number | null;
  business_date: string;
  at: string;
  user_id: string;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  client_request_id: string | null;
}

export interface ExpenseCategory {
  id: number;
  key: (typeof EXPENSE_CATEGORY_KEYS)[number] | null;
  name: string | null;
  is_active: number;
  sort_order: number;
}

export interface Refund {
  id: number;
  number: string;
  bill_id: number;
  order_id: number;
  business_date: string;
  at: string;
  user_id: string;
  approved_by: string | null;
  reason: RefundReason;
  note: string | null;
  subtotal: number;
  tax_amount: number;
  /** JSON. */
  tax_breakdown: string | null;
  round_off: number;
  total: number;
  tax_adjustable: number;
  /** JSON: titles, seller, client, original bill number and date. */
  document: string;
  client_request_id: string;
}

export interface RefundLine {
  id: number;
  refund_id: number;
  order_item_id: number;
  quantity: number;
  amount: number;
  taxable: number;
  tax_amount: number;
  /** JSON. */
  tax_breakdown: string | null;
  restocked: number;
}

export interface OrderItemStaff {
  order_item_id: number;
  staff_id: string;
  share: number;
}

export interface CommissionRule {
  id: number;
  staff_id: string | null;
  target: CommissionTarget;
  target_id: string | null;
  kind: CommissionKind;
  value: number;
  updated_at: string;
}

export interface CommissionEntry {
  id: number;
  staff_id: string;
  bill_id: number | null;
  order_item_id: number | null;
  refund_id: number | null;
  business_date: string;
  at: string;
  share: number;
  base: number;
  rule_kind: CommissionKind | null;
  rule_value: number | null;
  amount: number;
  reason: string | null;
  payout_id: number | null;
}

export interface TipEntry {
  id: number;
  payment_id: number;
  bill_id: number;
  staff_id: string;
  method: string;
  amount: number;
  business_date: string;
  payout_id: number | null;
}

export interface Payout {
  id: number;
  staff_id: string;
  from_date: string;
  to_date: string;
  commission: number;
  tips: number;
  adjustments: number;
  total: number;
  method: string;
  paid_at: string;
  paid_by: string;
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancel_reason: string | null;
  client_request_id: string | null;
}

export interface AuditEntry {
  id: string;
  at: string;
  user_id: string | null;
  user_name: string | null;
  role: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  amount: number | null;
  reason: string | null;
  approved_by: string | null;
  /** JSON, without passwords, PINs, contact details or notes. */
  before: string | null;
  after: string | null;
}
