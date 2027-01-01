/**
 * Scheduling types and value lists, shared by the database, API and screens.
 * Design: docs/design/scheduler.md. Instants are UTC ISO strings ending in `Z`,
 * dates are `YYYY-MM-DD`, wall times are `HH:MM`, lengths are whole minutes.
 */

export const VISIT_STATUSES = ['booked', 'confirmed', 'arrived', 'in_service', 'done', 'cancelled', 'no_show'] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

export const LINE_STATUSES = ['pending', 'in_progress', 'done', 'removed'] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

/** What the screens show. Paid is never stored: it comes from the bills. */
export const VISIT_STAGES = ['booked', 'confirmed', 'waiting', 'in_service', 'ready_to_pay', 'part_paid', 'paid', 'cancelled', 'no_show'] as const;
export type VisitStage = (typeof VISIT_STAGES)[number];

export const VISIT_SOURCES = ['booked', 'walk_in'] as const;
export type VisitSource = (typeof VISIT_SOURCES)[number];

export const CANCEL_REASONS = [
  'client_cancelled', 'late_cancel', 'client_left', 'salon_cancelled', 'booked_by_mistake', 'duplicate', 'other',
] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

export const RESOURCE_KINDS = ['chair', 'room', 'machine'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const BLOCK_KINDS = ['leave', 'break', 'blocked', 'closed'] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

export const CLASH_SEVERITIES = ['warn', 'override', 'never'] as const;
export type ClashSeverity = (typeof CLASH_SEVERITIES)[number];

export const CLASH_SEVERITY = {
  staff_busy: 'warn',
  cleanup_only: 'warn',
  outside_hours: 'warn',
  on_break: 'warn',
  client_busy: 'warn',
  blocked_time: 'warn',
  staff_on_leave: 'override',
  salon_closed: 'override',
  resource_full: 'override',
  resource_out_of_use: 'override',
  service_not_offered: 'override',
  staff_unavailable: 'never',
  time_skipped: 'never',
  visit_locked: 'never',
} as const satisfies Record<string, ClashSeverity>;
export type ClashType = keyof typeof CLASH_SEVERITY;

export interface Clash {
  type: ClashType;
  severity: ClashSeverity;
  /** Id of the line being saved. */
  line: string;
  /** Id of the other line, block, resource or person, when there is one. */
  with: string | null;
}

/** As the API answers it, with the place its line has in the request. */
export type PlacedClashView = Clash & { index: number };

export interface VisitLine {
  id: string;
  service_id: string;
  staff_id: string | null;
  /** True when the client named this person. */
  requested: boolean;
  resource_id: string | null;
  /** Null for a walk-in line that has not begun. */
  starts_at: string | null;
  duration: number;
  processing: number;
  finishing: number;
  cleanup: number;
  status: LineStatus;
  started_at: string | null;
  done_at: string | null;
}

export interface Visit {
  id: string;
  customer_id: string | null;
  status: VisitStatus;
  source: VisitSource;
  token: number | null;
  arrived_at: string | null;
  /** Set only when the desk moved a waiting client: the instant to queue them at. */
  queue_at?: string | null;
  lines: VisitLine[];
}

export interface StaffMember {
  id: string;
  name: string;
  does_services: boolean;
  /** Empty means all services. */
  category_ids: string[];
  /** Per-person overrides of what they offer; these win over the categories. */
  services: { service_id: string; offered: boolean }[];
  left_on: string | null;
}

export interface ServiceRef {
  id: string;
  category_id: string | null;
}

export interface Resource {
  id: string;
  name: string;
  kind: ResourceKind;
  group_name: string;
  capacity: number;
  is_active: boolean;
  sort_order: number;
}

/** `weekday` is 0 for Sunday. A weekday with no row is open 09:00 to 21:00. */
export interface OpeningHours {
  weekday: number;
  opens: string;
  closes: string;
  closed: boolean;
}

export interface ShiftBreak {
  starts: string;
  ends: string;
}

/** One weekday of a weekly pattern. A person with any row is off on the weekdays without one. */
export interface ShiftPattern {
  staff_id: string;
  weekday: number;
  starts: string;
  ends: string;
  breaks: ShiftBreak[];
}

/** Replaces the pattern on one date. */
export interface ShiftChange {
  staff_id: string;
  date: string;
  off: boolean;
  starts: string | null;
  ends: string | null;
  breaks: ShiftBreak[];
}

export interface TimeBlock {
  id: string;
  kind: BlockKind;
  staff_id: string | null;
  resource_id: string | null;
  starts_at: string;
  ends_at: string;
}

/** Everything the rules read. `visits` holds the saved visits around the time in question. */
export interface ScheduleData {
  timezone: string;
  business_day_start: string;
  staff: StaffMember[];
  services: ServiceRef[];
  resources: Resource[];
  opening_hours: OpeningHours[];
  shift_patterns: ShiftPattern[];
  shift_changes: ShiftChange[];
  blocks: TimeBlock[];
  visits: Visit[];
}

/** Who is asking. `can_manage` is `appointments.manage`. */
export interface Actor {
  can_manage: boolean;
  staff_id: string | null;
}

/** One ticket or bill of a visit. A ticket not yet billed has `paid: 0`. */
export interface BillFacts {
  total: number;
  paid: number;
}
