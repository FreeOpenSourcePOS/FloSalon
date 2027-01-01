/**
 * The sums of a refund, used by the server and by the screen that asks for one, so both show the same figure.
 * Every amount is in whole minor units.
 */

/** What `quantity` of a line comes to, from what is `left` of it; all that is left when no units remain after. */
export function quantityAmount(line: { net: number; quantity: number; left: number; leftQuantity: number }, quantity: number): number {
  if (quantity >= line.leftQuantity) return line.left;
  return Math.min(line.left, Math.round((line.net * quantity) / line.quantity));
}

/**
 * The refund that leaves nothing on any line is the rest of the bill, so that round off balances. Others are
 * rounded to `step` (a whole rupee where the bill was) and never come to more than the rest.
 */
export function refundTotal({ sum, billLeft, empties, step }: { sum: number; billLeft: number; empties: boolean; step: number }): number {
  return empties ? billLeft : Math.min(billLeft, Math.round(sum / step) * step);
}

/** `GET /refunds/refundable/:billId`. Amounts are in the store's currency. */
export interface Refundable {
  bill: { id: number; bill_number: string; total: number };
  client_name: string | null;
  lines: {
    order_item_id: number;
    name: string;
    /** A product whose stock is counted. */
    stocked: boolean;
    quantity: number;
    left_quantity: number;
    net: number;
    left: number;
    /** Sells a package, membership or voucher: refunded from there, not here. */
    prepaid?: boolean;
    /** What of such a line can still be refunded from its own page. */
    prepaid_left?: number;
    /** A session of a package or membership was used on it. */
    session_used?: boolean;
    /** What of `net` the package paid; refunding into it goes back to the package with the session. */
    package_paid?: number;
  }[];
  /** How the bill was paid and how much of that can still go back. */
  methods: { method: string; left: number }[];
  left: number;
  /** Partial refunds are rounded to a whole unit of the currency. */
  whole_units: boolean;
  /** Tips that can still be returned. */
  tip: number;
  /** False after the last date for reducing the tax of this bill. */
  tax_adjustable: boolean;
}
