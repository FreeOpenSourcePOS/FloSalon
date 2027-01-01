/**
 * Reminders, follow-ups, repeat bookings and the waitlist, shared by the API and the screens.
 * Design: docs/design/daily-running.md. Instants are UTC ISO strings, dates `YYYY-MM-DD`, wall times `HH:MM`,
 * and `local_start` is wall time in the store's zone as `YYYY-MM-DDTHH:MM`.
 */
import type { PlacedClashView } from './scheduling-types';

// ── Messages ────────────────────────────────────────────────────────────────

export const MESSAGE_KINDS = ['reminder', 'follow_up', 'waitlist'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/** `whatsapp`: the window was opened with the text. `other`: told in another way, such as by phone. */
export const MESSAGE_HOWS = ['whatsapp', 'other'] as const;
export type MessageHow = (typeof MESSAGE_HOWS)[number];

export interface ClientMessage {
  id: string;
  kind: MessageKind;
  how: MessageHow;
  at: string;
  by_name: string | null;
  /** The start a reminder or an offer was about. */
  for_start: string | null;
}

/** Body of `POST /reminders/messages`. The reference must fit the kind. */
export type MessageRequest = { how: MessageHow } & (
  | { kind: 'reminder'; appointment_id: string }
  | { kind: 'follow_up'; customer_id: string }
  | { kind: 'waitlist'; waitlist_id: string; for_start: string | null }
);

export const MAX_MESSAGE_LENGTH = 500;
export const PLACEHOLDERS = ['client', 'date', 'time', 'services', 'salon'] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

/** An empty text means the translated standard one. */
export interface MessageSettings {
  reminder_text: string;
  follow_up_text: string;
  waitlist_text: string;
  follow_up_days: number;
}
export const DEFAULT_MESSAGE_SETTINGS: MessageSettings = { reminder_text: '', follow_up_text: '', waitlist_text: '', follow_up_days: 60 };
export const FOLLOW_UP_DAYS = { min: 7, max: 365 } as const;

/** Every placeholder is replaced in one pass, so a client named "{date}" stays so. */
export const fillText = (text: string, values: Partial<Record<Placeholder, string>>): string =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) =>
    ((PLACEHOLDERS as readonly string[]).includes(key) ? values[key as Placeholder] ?? '' : whole));

// ── Reminders and follow-ups ────────────────────────────────────────────────

export const REMINDER_STATES = ['to_remind', 'reminded', 'confirmed', 'no_phone', 'past'] as const;
export type ReminderState = (typeof REMINDER_STATES)[number];

export interface ReminderRow {
  appointment_id: string;
  version: number;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  starts_at: string;
  local_start: string;
  business_date: string;
  services: string[];
  staff_names: string[];
  status: 'booked' | 'confirmed';
  state: ReminderState;
  message: ClientMessage | null;
  /** Of earlier visits; worth a call rather than a message. */
  no_shows: number;
}

export interface RemindersAnswer {
  date: string;
  today: string;
  tomorrow: string;
  rows: ReminderRow[];
  to_remind: number;
}

export const FOLLOW_UP_REASONS = ['missed', 'not_back'] as const;
export type FollowUpReason = (typeof FOLLOW_UP_REASONS)[number];

export interface FollowUpRow {
  customer_id: string;
  customer_name: string;
  customer_phone: string;
  reason: FollowUpReason;
  /** The business day of the missed visit, or of the last one. */
  last_date: string;
  services: string[];
  staff_name: string | null;
  /** The newest follow-up, whenever it was. */
  message: ClientMessage | null;
  /** Followed up in the last 30 days. */
  hidden: boolean;
}

export interface FollowUpsAnswer {
  rows: FollowUpRow[];
  days: number;
}

// ── Repeat bookings ─────────────────────────────────────────────────────────

export const REPEAT_LIMITS = { maxWeeks: 26, minCount: 2, maxCount: 26, maxDays: 731 } as const;

/** What `visits` and the calendar carry of a series. Not in a stylist's own view. */
export interface SeriesPlace {
  id: string;
  /** From 1, among those not cancelled. 0 for one that is cancelled itself. */
  position: number;
  total: number;
  /** Visits after this one that "this and later" would change. */
  later: number;
}

/** `count` includes the first visit. Dates are business days. */
export interface RepeatRequest {
  every_weeks: number;
  count: number;
  skip?: string[];
  book_anyway?: string[];
}

/** In `PUT /appointments/:id`: change the later ones too. Dates are the new ones. */
export interface FollowingRequest {
  skip?: string[];
  book_anyway?: string[];
}

/**
 * Body of `POST /appointments/series/check`, one of:
 * a booking that is not saved yet with `repeat`; a saved visit by `id` with `repeat`; a change of the visit
 * `id` with `following`. `booking` is the body that would be sent to save.
 */
export type SeriesCheckRequest =
  | { booking: object; repeat: RepeatRequest }
  | { id: string; repeat: RepeatRequest }
  | { id: string; booking: object; following: FollowingRequest };

export const SERIES_OUTCOMES = ['free', 'warn', 'blocked'] as const;
export type SeriesOutcome = (typeof SERIES_OUTCOMES)[number];

export interface SeriesDate {
  /** The business day the visit would be on. */
  date: string;
  local_start: string;
  /** The visit that would change; null for a new one. */
  appointment_id: string | null;
  outcome: SeriesOutcome;
  clashes: PlacedClashView[];
  nobody_free: boolean;
  /** Who would do each service, with the people picked for "any". */
  staff_names: (string | null)[];
}

/** The first visit, or the one being changed, is not in the list: its own check is `POST /appointments/check`. */
export interface SeriesCheckAnswer {
  dates: SeriesDate[];
}

/** 409 of the saving routes when a date has a clash that the request does not cover. Nothing was saved. */
export interface SeriesClashAnswer extends SeriesCheckAnswer {
  code: 'series_clash';
  error: string;
}

export interface SeriesResult {
  id: string;
  /** Visits made, changed or cancelled besides the one in the request. */
  changed: number;
  skipped: number;
}

// ── Waitlist ────────────────────────────────────────────────────────────────

export const WAITLIST_STATUSES = ['waiting', 'booked', 'closed'] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];
export const WAITLIST_LIMITS = { maxServices: 10, maxDaysAhead: 180, searchDays: 31, openings: 6 } as const;

/** Body of `POST /waitlist` and, with any part and `version`, of `PUT /waitlist/:id`. */
export interface WaitlistRequest {
  customer_id?: string | null;
  customer_name?: string;
  customer_phone?: string | null;
  service_ids: string[];
  /** Null for anyone. */
  staff_id: string | null;
  date_from: string;
  date_to: string;
  /** Wall times of the start; both or neither. */
  time_from: string | null;
  time_to: string | null;
  note?: string | null;
}

export interface WaitlistEntry {
  id: string;
  version: number;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  services: { id: string; name: string; available: boolean }[];
  staff_id: string | null;
  staff_name: string | null;
  date_from: string;
  date_to: string;
  time_from: string | null;
  time_to: string | null;
  note: string | null;
  status: WaitlistStatus;
  /** Still waiting, but the last date has passed. */
  passed: boolean;
  appointment_id: string | null;
  /** Closed, or booked with an appointment that was cancelled or missed. */
  can_reopen: boolean;
  created_at: string;
  /** The newest offer. */
  message: ClientMessage | null;
}

export interface Opening {
  starts_at: string;
  local_start: string;
  business_date: string;
  staff_names: (string | null)[];
}
