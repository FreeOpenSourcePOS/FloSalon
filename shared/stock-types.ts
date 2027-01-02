/**
 * Stock, shared by the API and the screens. Design: docs/design/stock-reports-phones.md 1.
 * Instants are UTC ISO strings, dates `YYYY-MM-DD` business days. Quantities have up to 3 decimals, money the
 * decimals of the store currency. The routes are under `/api/stock`.
 */

export const STOCK_REASONS = [
  'opening', 'sale', 'sale_undone', 'refund', 'purchase', 'purchase_undone', 'count', 'used', 'damaged', 'adjust',
] as const;
export type StockReason = (typeof STOCK_REASONS)[number];

/** What "Change stock" offers. `used` and `damaged` only take stock out. */
export const ADJUST_REASONS = ['used', 'damaged', 'adjust'] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];

export const PURCHASE_STATUSES = ['received', 'undone'] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];

export const COUNT_STATUSES = ['open', 'finished', 'cancelled'] as const;
export type CountStatus = (typeof COUNT_STATUSES)[number];

export const STOCK_LIMITS = {
  maxQuantity: 1_000_000,
  maxCost: 1_000_000_000,
  /** Lines of one purchase. */
  maxLines: 200,
  maxName: 100,
  maxPhone: 30,
  maxInvoiceNumber: 50,
  maxNote: 500,
  /** Movements in one answer of `GET /stock/moves`. */
  maxMoves: 5000,
} as const;

// ── Stock ───────────────────────────────────────────────────────────────────

export interface StockItem {
  id: string;
  name: string;
  sku: string | null;
  category_id: string | null;
  category_name: string | null;
  is_active: boolean;
  quantity: number;
  low_stock_threshold: number;
  /** At or below the threshold. */
  low: boolean;
  /** Of one. */
  cost: number;
  /** quantity × cost, a guide only. */
  value: number;
}

/** `GET /stock`. `low` is how many products are low, `value` the sum of the products' values. */
export interface StockList {
  products: StockItem[];
  low: number;
  value: number;
}

export interface StockMove {
  id: number;
  product_id: string;
  product_name: string;
  /** Signed, never 0. */
  quantity: number;
  /** On hand after it. */
  balance: number;
  reason: StockReason;
  /** The cost of one at the time. */
  unit_cost: number | null;
  order_id: number | null;
  order_number: string | null;
  refund_id: number | null;
  refund_number: string | null;
  purchase_id: string | null;
  purchase_number: string | null;
  count_id: string | null;
  note: string | null;
  business_date: string;
  at: string;
  created_by: string | null;
  by_name: string | null;
}

/**
 * `GET /stock/moves?product_id=&reason=&from=&to=`, newest first. `from` and `to` are business days, both
 * included. `more` says that older ones were left out.
 */
export interface StockMoveList {
  moves: StockMove[];
  more: boolean;
}

/** Body of `POST /stock/adjust`: exactly one of `change` (signed) and `quantity` (on hand afterwards). */
export type AdjustRequest = { product_id: string; reason: AdjustReason; note?: string | null } & (
  | { change: number; quantity?: never }
  | { quantity: number; change?: never }
);

// ── Suppliers ───────────────────────────────────────────────────────────────

export interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  note: string | null;
  /** A supplier is never deleted, only hidden. */
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

/** Body of `POST /stock/suppliers`, and of `PUT /stock/suppliers/:id`, where what is left out stays. */
export interface SupplierRequest {
  name?: string;
  phone?: string | null;
  note?: string | null;
  is_active?: boolean;
}

// ── Purchases ───────────────────────────────────────────────────────────────

/** A row of `GET /stock/purchases?from=&to=&supplier_id=`, newest first. `from` and `to` are on `date`. */
export interface PurchaseSummary {
  id: string;
  /** Such as PUR-270102-0001. */
  number: string;
  supplier_id: string | null;
  supplier_name: string | null;
  invoice_number: string | null;
  date: string;
  note: string | null;
  total: number;
  status: PurchaseStatus;
  line_count: number;
  created_by: string | null;
  by_name: string | null;
  created_at: string;
  undone_by: string | null;
  undone_by_name: string | null;
  undone_at: string | null;
}

export interface PurchaseLine {
  id: string;
  product_id: string;
  /** As it was called when received. */
  product_name: string;
  quantity: number;
  unit_cost: number;
  /** quantity × unit_cost. */
  amount: number;
}

export interface Purchase extends PurchaseSummary {
  lines: PurchaseLine[];
}

/** Body of `POST /stock/purchases`. The same `client_request_id` again answers with the saved purchase. */
export interface PurchaseRequest {
  client_request_id: string;
  supplier_id?: string | null;
  invoice_number?: string | null;
  /** Not after today. */
  date: string;
  note?: string | null;
  lines: { product_id: string; quantity: number; unit_cost: number }[];
}

// ── Counts ──────────────────────────────────────────────────────────────────

export interface StockCount {
  id: string;
  /** null: all tracked products. A category includes its subcategories. */
  category_id: string | null;
  category_name: string | null;
  status: CountStatus;
  note: string | null;
  /** Products counted so far. */
  counted: number;
  created_by: string | null;
  by_name: string | null;
  created_at: string;
  /** Of a finished or cancelled count. */
  finished_by: string | null;
  finished_by_name: string | null;
  finished_at: string | null;
}

export interface CountLine {
  product_id: string;
  product_name: string;
  sku: string | null;
  /** On hand now. */
  quantity: number;
  /** null when not counted, and so are the fields below it. */
  counted: number | null;
  /** On hand when it was counted. */
  expected: number | null;
  /** counted − expected. */
  difference: number | null;
  /** The difference at cost: of today while open, as applied once finished. */
  value: number | null;
  counted_by: string | null;
  by_name: string | null;
  counted_at: string | null;
}

/**
 * `GET /stock/counts/:id`. An open count lists every product it covers, by name; a finished or cancelled one
 * only those that were counted. `value` is the sum of the lines' values.
 */
export interface StockCountDetail extends StockCount {
  lines: CountLine[];
  value: number;
}

/** Body of `POST /stock/counts`. */
export interface CountRequest {
  category_id?: string | null;
  note?: string | null;
}

/** Body of `PUT /stock/counts/:id/lines/:productId`; null takes the count of the product back. */
export interface CountLineRequest {
  counted: number | null;
  /** `counted_at` of the line as it was when typing began. Another one by now is refused with `count_changed`. */
  seen: string | null;
}

// ── Answers ─────────────────────────────────────────────────────────────────

/** `POST /stock/adjust`, 201. */
export interface AdjustResponse { product: StockItem }
/** `GET /stock/suppliers`, and `POST` and `PUT` of one. */
export interface SupplierList { suppliers: Supplier[] }
export interface SupplierResponse { supplier: Supplier }
/** `GET /stock/purchases`, and `GET /:id`, `POST` and `POST /:id/undo`. */
export interface PurchaseList { purchases: PurchaseSummary[] }
export interface PurchaseResponse { purchase: Purchase }
/** `GET /stock/counts` (newest first), and `GET /:id`, `POST`, `finish` and `cancel`. */
export interface CountList { counts: StockCount[] }
export interface CountResponse { count: StockCountDetail }
export interface CountLineResponse { line: CountLine }

/**
 * Refusals a screen may act on, all 409 with `code`: `not_enough` (an adjustment, or the undoing of a purchase,
 * would leave less than nothing; `products`), `count_open` (`count_id`), `recount` (`products` to count again),
 * `count_changed` (someone else counted that line first).
 */
export interface StockRefusal {
  code: 'not_enough' | 'count_open' | 'recount' | 'count_changed';
  error: string;
  count_id?: string;
  products?: { id: string; name: string }[];
}
