/** The day report (docs/design/money.md 3): what closing stores and what the screen and the printer show. */
import type { CashDayStatus, CashMovementKind, ExpenseCategory } from './money-types';
import type { MoneyFigures } from './prepaid-types';

export interface DayMethod {
  method: string;
  expected: number;
  /** Null while open, for points, and for a terminal total left unchecked. */
  counted: number | null;
  difference: number | null;
}

export interface DayEntry {
  id: number;
  kind: CashMovementKind;
  method: string;
  amount: number;
  category_key: ExpenseCategory['key'];
  category_name: string | null;
  note: string | null;
  by: string;
  at: string;
  voided: boolean;
  void_reason: string | null;
}

export interface DayReport {
  salon: string;
  number: number;
  /** Zero while the day is open. */
  revision: number;
  business_date: string;
  opened_at: string;
  opened_by: string;
  closed_at: string | null;
  closed_by: string | null;
  opening_float: number;
  bills: number;
  gross: number;
  discounts: number;
  tax: number;
  refunds: number;
  /** Money taken less refunds, without tips. */
  net: number;
  /** `received` is `net`. Left out while nothing prepaid exists, and in reports stored before. */
  advance?: MoneyFigures;
  /** A null name is money nobody has been given yet. */
  tips: { name: string | null; amount: number }[];
  methods: DayMethod[];
  difference_reason: string | null;
  left_in_drawer: number | null;
  to_remove: number | null;
  entries: DayEntry[];
}

export interface PaymentChange {
  method: string;
  amount: number;
}

export interface CurrentDay {
  day: { id: number; version: number; report: DayReport } | null;
  suggested_float: number;
}

export interface PastDay {
  id: number;
  number: number;
  business_date: string;
  status: CashDayStatus;
  closed_by: string | null;
  differences: PaymentChange[];
  changed: boolean;
}

export interface PastDayView {
  id: number;
  status: CashDayStatus;
  version: number;
  report: DayReport;
  revisions: number[];
  reopen_reason: string | null;
  /** How expected money moved after this report was stored: payment corrections. */
  changes: PaymentChange[];
  can_reopen: boolean;
}
