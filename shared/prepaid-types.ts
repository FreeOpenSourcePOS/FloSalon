/**
 * Packages, memberships and gift vouchers (docs/design/repeat-visits.md 2 to 7): the rows, values and the
 * requests and answers of `/api/prepaid` and of the other routes that touch them. Dates are `YYYY-MM-DD`.
 */
import type { Approval, Refund, RefundReason } from './money-types';

export const PREPAID_KINDS = ['package', 'membership', 'voucher'] as const;
export type PrepaidKind = (typeof PREPAID_KINDS)[number];
export const PLAN_KINDS = ['package', 'membership'] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];
export const PREPAID_STATUSES = ['pending', 'active', 'cancelled', 'replaced'] as const;
export type PrepaidStatus = (typeof PREPAID_STATUSES)[number];
export const PREPAID_ENTRY_REASONS = ['sold', 'used', 'give_back', 'refund', 'cancel', 'adjust', 'transfer'] as const;
export type PrepaidEntryReason = (typeof PREPAID_ENTRY_REASONS)[number];
/** When tax is charged: at the sale of the holding, or when it is used. */
export const TAX_TIMINGS = ['sale', 'use'] as const;
export type TaxTiming = (typeof TAX_TIMINGS)[number];
export const VALID_UNITS = ['day', 'month'] as const;
export type ValidUnit = (typeof VALID_UNITS)[number];

/** Payment methods that are not money, like `wallet`. */
export const VOUCHER_METHOD = 'prepaid_voucher';
export const PACKAGE_METHOD = 'prepaid_package';

/** Used when neither the owner nor the tax pack says. Not confirmed by an accountant. */
export const TAX_TIMING_FALLBACK: Record<PrepaidKind, TaxTiming> = { package: 'sale', membership: 'sale', voucher: 'use' };

export const TAX_WHEN_CHOICES = ['pack', 'sale', 'use'] as const;
export type TaxWhen = (typeof TAX_WHEN_CHOICES)[number];
export const COMMISSION_PREPAID = ['paid_value', 'list_price'] as const;
export type CommissionPrepaid = (typeof COMMISSION_PREPAID)[number];

/** Settings, saved as text under these names. Only `PUT /prepaid/settings` writes them. */
export interface PrepaidSettings {
  tax_when_package: TaxWhen;
  tax_when_membership: TaxWhen;
  tax_when_voucher: TaxWhen;
  commission_prepaid: CommissionPrepaid;
  /** Null: vouchers do not expire. */
  voucher_valid_months: number | null;
  /** Empty: "Not exchangeable for cash". */
  voucher_terms: string;
  renewal_reminder_days: number;
}
export const DEFAULT_PREPAID_SETTINGS: PrepaidSettings = {
  tax_when_package: 'pack', tax_when_membership: 'pack', tax_when_voucher: 'pack', commission_prepaid: 'paid_value',
  voucher_valid_months: null, voucher_terms: '', renewal_reminder_days: 14,
};

/** `GET` and `PUT /prepaid/settings`; the `PUT` takes any part of `PrepaidSettings`. */
export interface PrepaidSettingsAnswer {
  settings: PrepaidSettings;
  /** What new sales get, and where it comes from. */
  tax: Record<PrepaidKind, { timing: TaxTiming; from: 'setting' | 'pack' | 'fallback' }>;
  /** False: "Not checked for your country". */
  pack_checked: boolean;
}

/** `code` of a refused request, beside `error`. A `stale` 409 carries `current`, the holding. */
export const PREPAID_ERRORS = [
  'stale', 'not_enough', 'expired', 'not_active', 'not_holder', 'not_covered', 'needs_client', 'in_use',
  'unknown_code', 'replaced', 'use_package_refund', 'mixed_tax',
] as const;
export type PrepaidErrorCode = (typeof PREPAID_ERRORS)[number];

// ── Plans ───────────────────────────────────────────────────────────────────

/** "6 sessions of any of these services". */
export interface PlanGroup {
  service_ids: string[];
  sessions: number;
}

export interface PrepaidPlan {
  id: string;
  kind: PlanKind;
  /** The hidden catalogue row a sale of it is a line of. */
  product_id: string;
  name: string;
  /** Package price, or membership fee. */
  price: number;
  /** Both null: no end. For a membership, the period. */
  valid_count: number | null;
  valid_unit: ValidUnit | null;
  groups: PlanGroup[];
  services_percent: number;
  products_percent: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

/** `POST /prepaid/plans` and `PUT /prepaid/plans/:id`. */
export interface PlanRequest {
  kind: PlanKind;
  name: string;
  price: number;
  valid_count: number | null;
  valid_unit: ValidUnit | null;
  groups: PlanGroup[];
  services_percent?: number;
  products_percent?: number;
  is_active?: boolean;
}

export interface PlanAnswer {
  plan: PrepaidPlan;
}

/** `GET /prepaid/plans?kind=`. */
export interface PlansAnswer {
  plans: PrepaidPlan[];
  /** The one catalogue row every voucher sale is a line of. */
  voucher_product_id: string;
}

// ── Holdings and their entries ──────────────────────────────────────────────

/** Saved on the holding at sale (`prepaid.terms`), so that editing a plan changes nothing sold. */
export interface PrepaidTerms {
  groups: (PlanGroup & { service_names: string[] })[];
  services_percent: number;
  products_percent: number;
}

export interface PrepaidBalance {
  sessions: number;
  /** Unused value. */
  amount: number;
}

export interface HoldingGroup {
  /** `prepaid_group` and `group_index`. */
  index: number;
  service_ids: string[];
  service_names: string[];
  sessions_sold: number;
  sessions_left: number;
  value_left: number;
}

export interface PrepaidHolding {
  id: string;
  kind: PrepaidKind;
  plan_id: string | null;
  name: string;
  /** Vouchers only; only the last four characters are shown without `prepaid.adjust`. */
  code: string | null;
  /** Holder; for a voucher the receiver, when a client. */
  customer_id: string | null;
  customer_name: string | null;
  buyer_customer_id: string | null;
  buyer_name: string | null;
  receiver_name: string | null;
  price: number;
  tax_at: TaxTiming;
  status: PrepaidStatus;
  /** Worked out from `ends_on`, never saved. */
  expired: boolean;
  starts_on: string | null;
  ends_on: string | null;
  sale_order_item_id: number | null;
  sale_bill_id: number | null;
  replaced_by: string | null;
  created_at: string;
  version: number;
  /** The sum of the entries. */
  balance: PrepaidBalance;
  groups: HoldingGroup[];
  services_percent: number;
  products_percent: number;
  people: { customer_id: string; name: string }[];
}

export interface PrepaidEntry {
  id: number;
  prepaid_id: string;
  group_index: number | null;
  sessions: number;
  amount: number;
  /** `amount` without tax. */
  base: number;
  reason: PrepaidEntryReason;
  bill_id: number | null;
  order_item_id: number | null;
  refund_id: number | null;
  business_date: string;
  at: string;
  created_by: string | null;
  note: string | null;
  client_request_id: string | null;
}

export interface PrepaidEntryView extends PrepaidEntry {
  created_by_name: string | null;
  bill_number: string | null;
  /** Of the order line: the service a use was for. */
  service_name: string | null;
  /** The money a refund gave back. */
  refund_total: number | null;
}

/** `GET /prepaid?kind=&customer_id=&q=`. By client: held, shared with them, or bought for another. */
export interface HoldingsAnswer {
  holdings: PrepaidHolding[];
}

/** `GET /prepaid/:id`. */
export interface HoldingEntriesAnswer {
  holding: PrepaidHolding;
  entries: PrepaidEntryView[];
}

/** Answer of the actions on one holding. */
export interface HoldingAnswer {
  holding: PrepaidHolding;
}

export interface Renewal extends PrepaidHolding {
  phone: string | null;
}

/** `GET /prepaid/renewals`: ending in the reminder days, and ended in the last 30. */
export interface RenewalsAnswer {
  ending: Renewal[];
  ended: Renewal[];
}

/** `POST /prepaid/lookup`; answered with `HoldingAnswer`. */
export interface LookupRequest {
  code: string;
}

// ── Actions ─────────────────────────────────────────────────────────────────

/** Every action names the holding's `version`; an old one gets 409 `stale`. */
interface Versioned {
  version: number;
}

/** `POST /prepaid/:id/extend`. */
export interface ExtendRequest extends Versioned {
  ends_on: string | null;
  reason: string;
}

/** `POST /prepaid/:id/cancel`. */
export interface CancelHoldingRequest extends Versioned {
  reason: string;
}

/** `POST /prepaid/:id/reissue`: a new code for a lost voucher; the answer is the new holding. */
export interface ReissueRequest extends Versioned {
  reason: string;
}

/** `POST /prepaid/:id/adjust`: `sessions` of a `group`, or an `amount` of a voucher; either may be negative. */
export interface AdjustRequest extends Versioned {
  group?: number;
  sessions?: number;
  amount?: number;
  reason: string;
  client_request_id: string;
}

/** `POST /prepaid/:id/give-back`: after payment, what this ticket line used. */
export interface GiveBackRequest extends Versioned {
  order_item_id: number;
  reason: string;
  client_request_id: string;
}

/** `POST /prepaid/:id/refund`. `back` adds up to the unused value less `fee`. */
export interface RefundUnusedRequest extends Versioned {
  fee: number;
  back: { method: string; amount: number }[];
  reason: RefundReason;
  note?: string;
  client_request_id: string;
  approval?: Approval;
}

export interface RefundUnusedAnswer {
  holding: PrepaidHolding;
  refund: Refund;
}

/** `POST /prepaid/:id/check` (no body). */
export interface CheckAnswer extends HoldingEntriesAnswer {
  problems: { problem: 'cancelled_item' | 'below_zero'; entry_id: number; order_item_id: number | null }[];
}

/** `POST /prepaid/:id/people`: the whole list of others who may use it. */
export interface PeopleRequest extends Versioned {
  customer_ids: string[];
}

/** `POST /prepaid/:id/print`; answered like the other print routes. */
export interface PrintHoldingRequest {
  /** Prints the balance and "Copy". */
  reprint?: boolean;
}

/** `GET /prepaid/:id/share`. */
export interface ShareAnswer {
  text: string;
  phone: string | null;
  /** With the whole code of a voucher, as the text has. */
  holding: PrepaidHolding;
}

// ── Tickets and payment ─────────────────────────────────────────────────────

/** `sale` on a ticket item. A plan line names `plan_id`; a voucher line names `value`. Quantity is 1. */
export interface ItemSaleRequest {
  plan_id?: string;
  value?: number;
  receiver?: { customer_id?: string; name?: string };
  /** Client ids the package is shared with. */
  people?: string[];
}

/** `use` on a ticket item, and the body of `PUT /orders/:id/items/:itemId/prepaid`. */
export interface ItemUseRequest {
  prepaid_id: string;
  group: number;
}

/**
 * On items of `POST /orders`, `/orders/:id/items` and `/tax/preview`, with `prepaid.use`.
 * `DELETE /orders/:id/items/:itemId/prepaid` takes a use off. Both answer `{ order }`.
 */
export interface PrepaidItemRequest {
  sale?: ItemSaleRequest;
  use?: ItemUseRequest;
}

/** New fields of an order item, and of a preview line. On a sale line `prepaid_group` is null. */
export interface PrepaidItemFields {
  prepaid_id: string | null;
  prepaid_group: number | null;
  /** Reduces the line like a discount, but is not one. */
  prepaid_cover: number;
  member_discount: number;
}

/** `POST /bills/:id/payment` with a voucher. The answer adds `voucher_left`. */
export interface VoucherPaymentRequest {
  method: typeof VOUCHER_METHOD;
  code: string;
  amount?: number;
  client_request_id?: string;
}

// ── Money figures ───────────────────────────────────────────────────────────

/**
 * Section 7: `earned = received - paid_in_advance + used`. Day close and the report summaries carry it as
 * `advance`, left out while nothing prepaid exists.
 */
export interface MoneyFigures {
  received: number;
  paid_in_advance: number;
  used: number;
  earned: number;
}

/** On rows of the register: vouchers sold to be taxed when used. An advance, not a supply. */
export interface RegisterAdvance {
  advance: number;
}

export interface HeldValue {
  valid: number;
  expired: number;
}

/** `GET /reports/prepaid?from=&to=`. `held` is as of now; vouchers without a client have a null id. */
export interface PrepaidReport {
  from: string;
  to: string;
  days: (MoneyFigures & { date: string })[];
  held: HeldValue & { clients: (HeldValue & { customer_id: string | null; name: string | null })[] };
}
