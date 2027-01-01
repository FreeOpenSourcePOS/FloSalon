/** Answers of the in-app reports. Every period is whole business days, `from` to `to`. */

/** GET /reports/items: every service and product sold in the period. */
export interface ItemsReport {
  items: {
    name: string;
    /** Null when the service or product is no longer on file. */
    kind: 'service' | 'retail' | null;
    quantity: number;
    /** After line discounts and before any bill discount, less refunds. */
    sales: number;
  }[];
}

/** GET /reports/tax. Adds up to the bills and credit notes of the same period. */
export interface TaxReport {
  rows: {
    title: string;
    rate: number;
    /** What the tax that still stands was charged on. */
    taxable: number;
    /** On bills. */
    tax: number;
    /** Taken off by credit notes, as a positive amount. */
    refunded: number;
    /** `tax - refunded`. */
    net: number;
  }[];
  totals: { tax: number; refunded: number; net: number };
}

export interface AppointmentCounts {
  /** Every visit on the book, whatever became of it. */
  booked: number;
  done: number;
  cancelled: number;
  no_show: number;
}

/** GET /reports/appointments. A visit counts once for each person with a line on it, and once in the totals. */
export interface AppointmentsReport {
  /** `staff_id` is null for work nobody was chosen for. */
  rows: (AppointmentCounts & { staff_id: string | null; name: string | null })[];
  totals: AppointmentCounts;
}

export interface RegisterAmounts {
  taxable: number;
  /** Voucher value that is not a supply yet. Left out while nothing prepaid exists. */
  advance?: number;
  tax: number;
  round_off: number;
  total: number;
  tax_breakdown: { title: string; rate: number; amount: number }[];
}

/** GET /reports/register: bills and credit notes with their tax. A credit note is negative. */
export interface RegisterReport {
  rows: (RegisterAmounts & {
    kind: 'bill' | 'credit_note' | 'refund_receipt';
    number: string;
    original_number: string | null;
    date: string;
    client_name: string | null;
    gstin: string | null;
    /** False on a credit note that came too late to lower tax. */
    tax_reduced: boolean;
  })[];
  totals: RegisterAmounts & { tax_not_reduced: number };
}
