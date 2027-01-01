/**
 * Client card, health, patch tests, colour formulas, merge and erase (docs/design/repeat-visits.md 1): the rows
 * and the requests and answers of `/api/clients`. Instants are UTC ISO strings, dates are `YYYY-MM-DD`.
 */
import type { Approval } from './money-types';
import type { PrepaidHolding } from './prepaid-types';

export const PATCH_TEST_RESULTS = ['pending', 'passed', 'reaction'] as const;
export type PatchTestResult = (typeof PATCH_TEST_RESULTS)[number];

/** Why a service that needs a test is warned about, judged for the appointment's date. */
export const PATCH_TEST_WARNINGS = ['none', 'expired', 'too_soon', 'pending', 'reaction'] as const;
export type PatchTestWarningState = (typeof PATCH_TEST_WARNINGS)[number];

/** Suggestions only, not confirmed: the maker's instructions decide. */
export const DEFAULT_PATCH_TEST_VALID_DAYS = 180;
export const DEFAULT_PATCH_TEST_WAIT_HOURS = 48;
export const MAX_FORMULA_LENGTH = 1000;
export const CARD_VISITS_PAGE = 20;

/** `code` of a refused request, beside `error`. */
export const CLIENT_ERRORS = [
  'patch_test', 'consent_needed', 'formula_locked', 'erased', 'unpaid_ticket', 'coming_appointment', 'has_balance',
] as const;
export type ClientErrorCode = (typeof CLIENT_ERRORS)[number];

/** On `/api/categories`, both ways. Null days means no test is needed; null hours means the default. */
export interface CategoryPatchTest {
  patch_test_valid_days: number | null;
  patch_test_wait_hours: number | null;
}

export interface ClientHealth {
  allergies: string | null;
  health_notes: string | null;
  guardian_name: string | null;
  consent_at: string | null;
  consent_by: string | null;
  consent_by_name: string | null;
  withdrawn_at: string | null;
  updated_at: string | null;
  updated_by: string | null;
}

/** `PUT /clients/:id/health`. `consent` is the tick; without it nothing is saved. */
export interface SaveHealthRequest {
  allergies: string;
  health_notes: string;
  guardian_name?: string;
  consent: boolean;
}

/** Answer of the save, and of `POST /clients/:id/health/withdraw` (which takes no body). */
export interface HealthAnswer {
  health: ClientHealth;
}

export interface PatchTest {
  id: string;
  customer_id: string;
  category_id: string;
  category_name: string;
  tested_at: string;
  result: PatchTestResult;
  valid_until: string | null;
  note: string | null;
  recorded_by: string | null;
  recorded_by_name: string | null;
  created_at: string;
  updated_at: string;
}

/** `POST /clients/:id/patch-tests`. */
export interface RecordPatchTestRequest {
  category_id: string;
  tested_at: string;
  result?: PatchTestResult;
  note?: string;
}

/** `PUT /clients/patch-tests/:id`. */
export interface PatchTestResultRequest {
  result: PatchTestResult;
  note?: string;
}

export interface PatchTestAnswer {
  patch_test: PatchTest;
}

/** Where the newest test of one category stands, for the card. */
export interface PatchTestStatus {
  category_id: string;
  category_name: string;
  state: 'passed' | PatchTestWarningState;
  tested_at: string | null;
  valid_until: string | null;
}

export interface PatchTestWarning extends Omit<PatchTestStatus, 'state'> {
  service_id: string;
  state: PatchTestWarningState;
  wait_hours: number;
}

export interface ClientAlert {
  allergies: string | null;
  health_notes: string | null;
}

/** `GET /clients/:id/alerts?service_ids=a,b&date=YYYY-MM-DD`; both query values may be left out. */
export interface ClientAlertsAnswer {
  alert: ClientAlert;
  patch_tests: PatchTestWarning[];
}

/**
 * What a calendar entry and a board card carry besides the visit. `client_alert` only with `health.view`.
 * `patch_warnings` are for the services still to be done, judged for the appointment's date.
 */
export interface VisitClientExtras {
  client_alert: ClientAlert | null;
  /** Without `records.view-all` it has no `customer_id`: it is copied with `POST /clients/formulas/:id/copy`. */
  last_formula: (Omit<ColourFormula, 'customer_id'> & { customer_id?: string }) | null;
  patch_warnings: PatchTestWarning[];
}

/** `patch_test` in the body of `POST /appointments/:id/lines/:lineId/start`, to start anyway. */
export interface PatchTestSkip {
  reason: string;
  /** After a reaction, a manager or owner (`health.override`); answered with 403 `approval_needed` without. */
  approval?: Approval;
}

/** The 409 of `start` without it. With `no_client` there is no card to check and `warnings` is empty. */
export interface PatchTestRefusal {
  error: string;
  code: 'patch_test';
  warnings: PatchTestWarning[];
  no_client: boolean;
}

export interface ColourFormula {
  id: string;
  customer_id: string;
  appointment_id: string | null;
  category_id: string | null;
  service_name: string;
  formula: string;
  staff_id: string | null;
  staff_name: string | null;
  business_date: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  /** True on the business day it was written. */
  editable: boolean;
}

/** `GET /clients/:id/formulas`, newest first. */
export interface FormulasAnswer {
  formulas: ColourFormula[];
}

/** `POST /clients/:id/formulas`; "Copy" sends the last one's text. */
export interface NewFormulaRequest {
  service_name: string;
  formula: string;
  category_id?: string | null;
  appointment_id?: string | null;
  staff_id?: string | null;
}

/** `PUT /clients/formulas/:id`; 409 `formula_locked` after the day it was written. */
export interface EditFormulaRequest {
  service_name?: string;
  formula: string;
}

export interface FormulaAnswer {
  formula: ColourFormula;
}

/** Without `records.view-all` only id, name, phone and notes are set. */
export interface CardClient {
  id: string;
  name: string;
  phone: string | null;
  notes: string | null;
  email?: string | null;
  address?: string | null;
  gstin?: string | null;
  created_at?: string;
  erased_at?: string | null;
  /** "Do not message": never in the follow-up list. */
  no_follow_up?: boolean;
}

export interface CardVisitService {
  name: string;
  staff_id: string | null;
  staff_name: string | null;
  resource_name: string | null;
}

/** A visit, or a ticket without an appointment. Stylists and assistants get their own lines only, no amounts. */
export interface CardVisit {
  appointment_id: string | null;
  order_id: number | null;
  at: string;
  business_date: string;
  services: CardVisitService[];
  formulas: ColourFormula[];
  products: { name: string; quantity: number }[];
  amount?: number;
}

/** `GET /clients/:id/visits?before=`. `next_before` goes into `before` for the next page; null at the end. */
export interface CardVisitsAnswer {
  visits: CardVisit[];
  next_before: string | null;
}

export interface ClientSpending {
  /** Money paid less refunds. */
  spent: number;
  points: number;
  sessions_used: number;
  prepaid_used: number;
}

/** `GET /clients/:id/card`. A part the role may not see is left out. */
export interface ClientCard {
  client: CardClient;
  coming: CardVisit[];
  formulas: ColourFormula[];
  health?: ClientHealth;
  patch_tests?: PatchTest[];
  patch_status?: PatchTestStatus[];
  spending?: ClientSpending;
  holdings?: PrepaidHolding[];
}

/** `POST /clients/merge`. 409 `erased` when either card is. */
export interface MergeClientsRequest {
  keep_id: string;
  merge_id: string;
}

export interface MergeClientsAnswer {
  client: CardClient;
}

/** `DELETE /customers/:id`. `cancel_balances` needs `prepaid.cancel`. */
export interface EraseClientRequest {
  cancel_balances?: boolean;
}

export interface EraseClientAnswer {
  message: string;
}
