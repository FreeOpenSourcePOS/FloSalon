/**
 * The scheduling rules of docs/design/scheduler.md, shared by the API and the UI.
 * Pure: no database, no network and no clock. Callers pass `now` in.
 */
import { businessDateForInstant, instantForLocalTime } from './business-date';
import { CLASH_SEVERITY } from './scheduling-types';
import type {
  Actor, BillFacts, CancelReason, Clash, ClashType, ScheduleData, ShiftBreak,
  StaffMember, Visit, VisitLine, VisitStage, VisitStatus,
} from './scheduling-types';

/** Half-open `[start, end)` in epoch milliseconds, so touching ends do not overlap. */
export interface Interval {
  start: number;
  end: number;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;
const anyOverlap = (a: Interval[], b: Interval[]) => a.some((x) => b.some((y) => overlaps(x, y)));
const span = (start: number, end: number): Interval[] => (end > start ? [{ start, end }] : []);
const iso = (ms: number) => new Date(ms).toISOString();
const addDays = (date: string, days: number) => iso(Date.parse(`${date}T00:00:00Z`) + days * DAY).slice(0, 10);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const businessDate = (ms: number, data: ScheduleData) =>
  businessDateForInstant({ instant: new Date(ms), timezone: data.timezone, startTime: data.business_day_start });

const live = (visit: Visit) => visit.status !== 'cancelled' && visit.status !== 'no_show';
const openLines = (visit: Visit) => visit.lines.filter((line) => line.status !== 'removed');
const lineStart = (line: VisitLine) => line.started_at ?? line.starts_at;
const clientMinutes = (line: VisitLine) => line.duration + line.processing + line.finishing;

// ── Time blocks (3.2) ────────────────────────────────────────────────────────

export interface LineBlocks {
  /** Active and finishing: the person is needed. Clean-up is separate. */
  work: Interval[];
  cleanup: Interval[];
  /** Work and clean-up together. */
  staff: Interval[];
  client: Interval[];
  resource: Interval[];
}

/**
 * When a line keeps its person, client and resource busy. A line marked done early
 * ends then. With `now`, a running line that is over time stays busy past `now`.
 */
export function lineBlocks(line: VisitLine, now?: Date): LineBlocks {
  const from = lineStart(line);
  if (!from || line.status === 'removed') return { work: [], cleanup: [], staff: [], client: [], resource: [] };
  const start = Date.parse(from);
  const activeEnd = start + line.duration * MINUTE;
  const processingEnd = activeEnd + line.processing * MINUTE;
  let end = processingEnd + line.finishing * MINUTE;
  let work = [...span(start, activeEnd), ...span(processingEnd, end)];
  if (line.status === 'done' && line.done_at && Date.parse(line.done_at) < end) {
    end = Math.max(start, Date.parse(line.done_at));
    work = work.flatMap((part) => span(part.start, Math.min(part.end, end)));
  } else if (line.status === 'in_progress' && now && now.getTime() >= end) {
    work = [...work, ...span(end, now.getTime() + MINUTE)];
    end = now.getTime() + MINUTE;
  }
  const cleanup = span(end, end + line.cleanup * MINUTE);
  return {
    work,
    cleanup,
    staff: [...work, ...cleanup],
    client: span(start, end),
    resource: span(start, end + line.cleanup * MINUTE),
  };
}

// ── Working time (3.4, 3.8) ──────────────────────────────────────────────────

/** A wall time as an instant. A time that daylight saving skips means the next real minute. */
function wallInstant(date: string, time: string, timezone: string): number {
  const wall = Date.parse(`${date}T${time}:00Z`);
  for (let minute = 0; minute <= 24 * 60; minute++) {
    const [day, clock] = iso(wall + minute * MINUTE).split('T');
    const instant = instantForLocalTime(day, clock.slice(0, 5), timezone);
    if (instant) return instant.getTime();
  }
  throw new RangeError(`No such time: ${date} ${time} in ${timezone}`);
}

/** Wall times on one date. An end that is not after its start is on the next day. */
function wallSpan(date: string, starts: string, ends: string, timezone: string): Interval[] {
  return span(wallInstant(date, starts, timezone), wallInstant(ends > starts ? date : addDays(date, 1), ends, timezone));
}

export function openingWindow(date: string, data: ScheduleData): Interval[] {
  const hours = data.opening_hours.find((row) => row.weekday === weekday(date));
  if (hours?.closed) return [];
  return wallSpan(date, hours?.opens ?? '09:00', hours?.closes ?? '21:00', data.timezone);
}

/** A person's shift and breaks on a business date. No pattern set means opening hours. */
export function shiftFor(date: string, staffId: string, data: ScheduleData): { shift: Interval[]; breaks: Interval[] } {
  const change = data.shift_changes.find((row) => row.staff_id === staffId && row.date === date);
  const pattern = data.shift_patterns.filter((row) => row.staff_id === staffId);
  if (!change && !pattern.length) return { shift: openingWindow(date, data), breaks: [] };
  const day = change ?? pattern.find((row) => row.weekday === weekday(date));
  if (!day || (change && change.off) || !day.starts || !day.ends) return { shift: [], breaks: [] };
  const { starts, ends } = day;
  // In an overnight shift, a break earlier on the clock than the start is after midnight.
  const breakSpan = (pause: ShiftBreak) =>
    wallSpan(pause.starts < starts ? addDays(date, 1) : date, pause.starts, pause.ends, data.timezone);
  return { shift: wallSpan(date, starts, ends, data.timezone), breaks: day.breaks.flatMap(breakSpan) };
}

/** Opening hours, narrowed to the person's shift when one is named, for the dates around an instant. */
function workingTime(at: number, staffId: string | null, data: ScheduleData): { open: Interval[]; breaks: Interval[] } {
  const date = businessDate(at, data);
  const open: Interval[] = [];
  const breaks: Interval[] = [];
  for (const day of [addDays(date, -1), date, addDays(date, 1)]) {
    const opening = openingWindow(day, data);
    if (!staffId) {
      open.push(...opening);
      continue;
    }
    const own = shiftFor(day, staffId, data);
    breaks.push(...own.breaks);
    for (const a of opening) for (const b of own.shift) open.push(...span(Math.max(a.start, b.start), Math.min(a.end, b.end)));
  }
  return { open, breaks };
}

function covered(part: Interval, windows: Interval[]): boolean {
  let reached = part.start;
  for (const window of [...windows].sort((a, b) => a.start - b.start)) {
    if (window.start <= reached) reached = Math.max(reached, window.end);
  }
  return reached >= part.end;
}

/**
 * The instant to save for a time picked on a business date's sheet: a time before the
 * business day starts is after midnight. A time daylight saving skips is refused.
 */
export function resolveStart(
  date: string, time: string, lineId: string, data: Pick<ScheduleData, 'timezone' | 'business_day_start'>,
): { starts_at: string } | { clash: Clash } {
  const day = time < data.business_day_start ? addDays(date, 1) : date;
  const instant = instantForLocalTime(day, time, data.timezone);
  return instant ? { starts_at: instant.toISOString() } : { clash: clash('time_skipped', lineId) };
}

// ── Clashes (3.5) ────────────────────────────────────────────────────────────

function clash(type: ClashType, line: string, other: string | null = null): Clash {
  return { type, severity: CLASH_SEVERITY[type], line, with: other };
}

export function canDoService(person: StaffMember, serviceId: string, data: ScheduleData): boolean {
  const own = person.services.find((row) => row.service_id === serviceId);
  if (own) return own.offered;
  if (!person.category_ids.length) return true;
  const category = data.services.find((row) => row.id === serviceId)?.category_id;
  return !!category && person.category_ids.includes(category);
}

function personClashes(line: VisitLine, data: ScheduleData): Clash[] {
  if (!line.staff_id) return [];
  const person = data.staff.find((row) => row.id === line.staff_id);
  if (!person || person.left_on || !person.does_services) return [clash('staff_unavailable', line.id, line.staff_id)];
  return canDoService(person, line.service_id, data) ? [] : [clash('service_not_offered', line.id, person.id)];
}

/** Opening hours, shift, breaks, leave, closed days and blocked time. */
function timeClashes(line: VisitLine, mine: LineBlocks, data: ScheduleData): Clash[] {
  const [client] = mine.client;
  if (!client) return [];
  const found: Clash[] = [];
  const { open, breaks } = workingTime(client.start, line.staff_id, data);
  if (!covered(client, open)) found.push(clash('outside_hours', line.id));
  if (anyOverlap(mine.staff, breaks)) found.push(clash('on_break', line.id));
  for (const block of data.blocks) {
    const time = [{ start: Date.parse(block.starts_at), end: Date.parse(block.ends_at) }];
    const person = !!line.staff_id && block.staff_id === line.staff_id;
    const resource = !!line.resource_id && block.resource_id === line.resource_id;
    const everyone = !block.staff_id && !block.resource_id;
    if (block.kind === 'closed') {
      if (anyOverlap(mine.client, time)) found.push(clash('salon_closed', line.id, block.id));
    } else if (block.kind === 'leave') {
      if ((person || everyone) && anyOverlap(mine.client, time)) found.push(clash('staff_on_leave', line.id, block.id));
    } else if (((person || everyone) && anyOverlap(mine.staff, time)) || (resource && anyOverlap(mine.resource, time))) {
      found.push(clash(block.kind === 'break' ? 'on_break' : 'blocked_time', line.id, block.id));
    }
  }
  return found;
}

interface Booked {
  line: VisitLine;
  blocks: LineBlocks;
  sameVisit: boolean;
  sameClient: boolean;
}

/** Every other line that holds time: the rest of this visit, then other live visits. */
function bookedLines(visit: Visit, lineId: string, data: ScheduleData, now: Date): Booked[] {
  const booked = (other: Visit, sameVisit: boolean) => {
    const sameClient = !sameVisit && !!visit.customer_id && other.customer_id === visit.customer_id;
    return openLines(other)
      .filter((line) => !sameVisit || line.id !== lineId)
      .map((line) => ({ line, blocks: lineBlocks(line, now), sameVisit, sameClient }));
  };
  const others = data.visits.filter((other) => other.id !== visit.id && live(other));
  return [...booked(visit, true), ...others.flatMap((other) => booked(other, false))];
}

/** How many of the intervals run at once, at most, inside the window. */
function peak(intervals: Interval[], window: Interval): number {
  const edges = intervals
    .filter((interval) => overlaps(interval, window))
    .flatMap((interval) => [[Math.max(interval.start, window.start), 1], [Math.min(interval.end, window.end), -1]])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let running = 0;
  let most = 0;
  for (const [, step] of edges) most = Math.max(most, (running += step));
  return most;
}

function resourceClashes(line: VisitLine, mine: LineBlocks, others: Booked[], data: ScheduleData): Clash[] {
  if (!line.resource_id) return [];
  const resource = data.resources.find((row) => row.id === line.resource_id);
  if (!resource?.is_active) return [clash('resource_out_of_use', line.id, line.resource_id)];
  const [window] = mine.resource;
  if (!window) return [];
  const using = others
    .filter((other) => other.line.resource_id === resource.id)
    // Clean-up between two services of one visit is not a second use.
    .filter((other) => !other.sameVisit || anyOverlap(mine.client, other.blocks.client))
    .flatMap((other) => other.blocks.resource);
  return peak(using, window) >= resource.capacity ? [clash('resource_full', line.id, resource.id)] : [];
}

function bookingClashes(line: VisitLine, mine: LineBlocks, others: Booked[]): Clash[] {
  const found: Clash[] = [];
  for (const other of others) {
    if (line.staff_id && other.line.staff_id === line.staff_id) {
      if (anyOverlap(mine.work, other.blocks.work)) found.push(clash('staff_busy', line.id, other.line.id));
      else if (!other.sameVisit && anyOverlap(mine.staff, other.blocks.staff)) {
        found.push(clash('cleanup_only', line.id, other.line.id));
      }
    }
    if (other.sameClient && anyOverlap(mine.client, other.blocks.client)) {
      found.push(clash('client_busy', line.id, other.line.id));
    }
  }
  return found;
}

function lineClashes(visit: Visit, line: VisitLine, data: ScheduleData, now: Date): Clash[] {
  const mine = lineBlocks(line, now);
  const others = bookedLines(visit, line.id, data, now);
  return [
    ...personClashes(line, data),
    ...timeClashes(line, mine, data),
    ...bookingClashes(line, mine, others),
    ...resourceClashes(line, mine, others, data),
  ];
}

const SAVED_FIELDS = [
  'service_id', 'staff_id', 'resource_id', 'starts_at', 'duration', 'processing', 'finishing', 'cleanup', 'status',
] as const;
const sameLine = (a: VisitLine, b: VisitLine) => SAVED_FIELDS.every((field) => a[field] === b[field]);

/**
 * Every clash of a visit as it is about to be saved. The saved copy in `data.visits`
 * (same id) is replaced by it. A start in the past is allowed, and only noted.
 */
export function checkVisit(
  visit: Visit, data: ScheduleData, now: Date, paidLineIds: readonly string[] = [],
): { clashes: Clash[]; inPast: boolean } {
  if (!live(visit)) return { clashes: openLines(visit).map((line) => clash('visit_locked', line.id)), inPast: false };
  const saved = data.visits.find((other) => other.id === visit.id);
  const clashes: Clash[] = [];
  let inPast = false;
  for (const id of paidLineIds) {
    const before = saved?.lines.find((line) => line.id === id);
    const after = visit.lines.find((line) => line.id === id);
    if (before && (!after || !sameLine(before, after))) clashes.push(clash('visit_locked', id));
  }
  for (const line of openLines(visit)) {
    const before = saved?.lines.find((other) => other.id === line.id);
    // A finished or paid line that is not being changed is history.
    if (before && sameLine(before, line) && (line.status === 'done' || paidLineIds.includes(line.id))) continue;
    const start = lineStart(line);
    if (start && Date.parse(start) < now.getTime()) inPast = true;
    clashes.push(...lineClashes(visit, line, data, now));
  }
  return { clashes, inPast };
}

// ── Line timing (3.1, 4) ─────────────────────────────────────────────────────

const shifted = (line: VisitLine, by: number): VisitLine =>
  line.starts_at ? { ...line, starts_at: iso(Date.parse(line.starts_at) + by) } : line;

/**
 * Starts for new lines in order: each after everything before it has ended, or with
 * `sameTime`, together with the line before it.
 */
export function timeLines(lines: (VisitLine & { sameTime?: boolean })[], startsAt: string): VisitLine[] {
  let previous = Date.parse(startsAt);
  let ends = previous;
  return lines.map(({ sameTime, ...line }) => {
    previous = sameTime ? previous : ends;
    ends = Math.max(ends, previous + clientMinutes(line) * MINUTE);
    return { ...line, starts_at: iso(previous) };
  });
}

/** Moves the lines not yet started so the first begins at `startsAt`, keeping the gaps. */
export function moveVisit(lines: VisitLine[], startsAt: string): VisitLine[] {
  const starts = lines.flatMap((line) => (line.status === 'pending' && line.starts_at ? [Date.parse(line.starts_at)] : []));
  if (!starts.length) return lines;
  const by = Date.parse(startsAt) - Math.min(...starts);
  return lines.map((line) => (line.status === 'pending' ? shifted(line, by) : line));
}

/**
 * Starts one line of a visit. A late start moves the later unstarted lines of this
 * visit by the same delay. Starting a line already started changes nothing.
 */
export function startLine(lines: VisitLine[], lineId: string, now: Date): VisitLine[] {
  const target = lines.find((line) => line.id === lineId);
  if (!target || target.status !== 'pending') return lines;
  const planned = target.starts_at ? Date.parse(target.starts_at) : null;
  const delay = planned === null ? 0 : Math.max(0, now.getTime() - planned);
  return lines.map((line) => {
    if (line.id === lineId) {
      return { ...line, status: 'in_progress', started_at: now.toISOString(), starts_at: line.starts_at ?? now.toISOString() };
    }
    const later = planned !== null && line.status === 'pending' && line.starts_at && Date.parse(line.starts_at) > planned;
    return later ? shifted(line, delay) : line;
  });
}

// ── Choosing people and resources (3.1, 3.3, 4) ──────────────────────────────

/** The line as if it began at its planned start, or now when it has none. */
function placed(visit: Visit, lineId: string, now: Date): VisitLine {
  const line = visit.lines.find((row) => row.id === lineId);
  if (!line) throw new Error(`No line ${lineId} in visit ${visit.id}`);
  return { ...line, starts_at: line.starts_at ?? now.toISOString() };
}

const byName = (a: StaffMember, b: StaffMember) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** People who can take this line with no clash of their own, by name. */
export function freePeople(visit: Visit, lineId: string, data: ScheduleData, now: Date): StaffMember[] {
  const line = placed(visit, lineId, now);
  return data.staff
    .filter((person) => {
      const tried = { ...line, staff_id: person.id, resource_id: null };
      // With no resource and no client, every clash left is about the person or the salon.
      return !lineClashes({ ...visit, customer_id: null }, tried, data, now).length;
    })
    .sort(byName);
}

/** "Any available": the free person with the fewest booked minutes that day. */
export function anyAvailable(visit: Visit, lineId: string, data: ScheduleData, now: Date): StaffMember | null {
  const date = businessDate(Date.parse(placed(visit, lineId, now).starts_at!), data);
  const lines = data.visits
    .filter((other) => other.id !== visit.id && live(other))
    .concat(visit)
    .flatMap((other) => other.lines)
    .filter((line) => line.id !== lineId);
  const booked = (person: StaffMember) =>
    lines
      .filter((line) => line.staff_id === person.id)
      .flatMap((line) => lineBlocks(line).staff)
      .filter((part) => businessDate(part.start, data) === date)
      .reduce((sum, part) => sum + part.end - part.start, 0);
  return freePeople(visit, lineId, data, now).sort((a, b) => booked(a) - booked(b) || byName(a, b))[0] ?? null;
}

/** Free people, longest idle first: since their last work today, or else since their shift began. */
export function longestIdle(visit: Visit, lineId: string, data: ScheduleData, now: Date): StaffMember[] {
  const today = businessDate(now.getTime(), data);
  const ends = data.visits
    .filter(live)
    .flatMap((other) => other.lines)
    .flatMap((line) => lineBlocks(line).staff.map((part) => ({ staffId: line.staff_id, end: part.end })))
    .filter((part) => part.end <= now.getTime() && businessDate(part.end, data) === today);
  const idleSince = (person: StaffMember) => {
    const own = ends.filter((part) => part.staffId === person.id).map((part) => part.end);
    return own.length ? Math.max(...own) : (shiftFor(today, person.id, data).shift[0]?.start ?? now.getTime());
  };
  return freePeople(visit, lineId, data, now).sort((a, b) => idleSince(a) - idleSince(b) || byName(a, b));
}

/** The first resource of the group, in salon order, with room and nothing blocking it. */
export function freeResource(visit: Visit, lineId: string, group: string, data: ScheduleData, now: Date): string | null {
  const line = placed(visit, lineId, now);
  const found = data.resources
    .filter((resource) => resource.group_name === group && resource.is_active)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))
    .find((resource) => {
      const tried = { ...line, staff_id: null, resource_id: resource.id };
      const mine = lineBlocks(tried, now);
      const blocked = data.blocks.some((block) =>
        block.resource_id === resource.id &&
        anyOverlap(mine.resource, [{ start: Date.parse(block.starts_at), end: Date.parse(block.ends_at) }]));
      return !blocked && !resourceClashes(tried, mine, bookedLines(visit, lineId, data, now), data).length;
    });
  return found?.id ?? null;
}

// ── Statuses (3.6) ───────────────────────────────────────────────────────────

export interface StatusChange {
  to: VisitStatus;
  actor: Actor;
  now: Date;
  /** True once any payment is recorded on the visit. */
  paid?: boolean;
  cancelReason?: CancelReason | null;
  note?: string | null;
}

export type StatusRefusal =
  | 'not_allowed' | 'permission' | 'before_start' | 'no_started_line' | 'lines_open'
  | 'lines_started' | 'another_day' | 'paid' | 'reason_required' | 'note_required';

const NEXT_VISIT_STATUS: Record<VisitStatus, readonly VisitStatus[]> = {
  booked: ['confirmed', 'arrived', 'in_service', 'done', 'cancelled', 'no_show'],
  confirmed: ['booked', 'arrived', 'in_service', 'done', 'cancelled', 'no_show'],
  arrived: ['booked', 'in_service', 'done', 'cancelled'],
  in_service: ['arrived', 'done'],
  done: ['in_service'],
  cancelled: ['booked'],
  no_show: ['booked'],
};

/**
 * Why a status change is refused, or null when it is allowed. `visit.lines` are the
 * lines as they are after the line action (start, done, undo) that asks for it.
 */
export function statusRefusal(visit: Visit, change: StatusChange, data: ScheduleData): StatusRefusal | null {
  const { to, actor, now } = change;
  const from = visit.status;
  const lines = openLines(visit);
  const repeat = from === to && (to === 'arrived' || to === 'in_service' || to === 'done');
  if (!repeat && !NEXT_VISIT_STATUS[from].includes(to)) return 'not_allowed';

  if (!actor.can_manage) {
    const own = !!actor.staff_id && lines.some((line) => line.staff_id === actor.staff_id);
    const theirs =
      (to === 'arrived' && from !== 'in_service') ||
      (to === 'in_service' && from !== 'done') ||
      (to === 'done' && (from === 'in_service' || from === 'done'));
    if (!own || !theirs) return 'permission';
  }
  if (repeat) return null;

  const started = lines.some((line) => line.status === 'in_progress' || line.status === 'done');
  if (to === 'no_show') {
    const starts = lines.flatMap((line) => (line.starts_at ? [Date.parse(line.starts_at)] : []));
    if (!starts.length || Math.min(...starts) >= now.getTime()) return 'before_start';
  }
  if (to === 'in_service' && from !== 'done' && !lines.some((line) => line.status === 'in_progress')) return 'no_started_line';
  if (to === 'done' && from === 'in_service' && (!lines.length || lines.some((line) => line.status !== 'done'))) return 'lines_open';
  if (from === 'in_service' && to === 'arrived') {
    if (started) return 'lines_started';
    const arrived = visit.arrived_at ? Date.parse(visit.arrived_at) : now.getTime();
    if (businessDate(arrived, data) !== businessDate(now.getTime(), data)) return 'another_day';
  }
  if (change.paid && (to === 'cancelled' || from === 'done')) return 'paid';
  if (to === 'cancelled') {
    if (!change.cancelReason) return 'reason_required';
    if (change.cancelReason === 'other' && !change.note?.trim()) return 'note_required';
  }
  return null;
}

/** The stage shown: the stored status, and for a finished visit what its bills say. */
export function visitStage(status: VisitStatus, bills: readonly BillFacts[] = []): VisitStage {
  if (status === 'arrived') return 'waiting';
  if (status !== 'done') return status;
  const total = bills.reduce((sum, bill) => sum + bill.total, 0);
  const paid = bills.reduce((sum, bill) => sum + bill.paid, 0);
  if (bills.length && paid > total - 0.005) return 'paid';
  return paid > 0 ? 'part_paid' : 'ready_to_pay';
}

// ── Queue (4) ────────────────────────────────────────────────────────────────

/** Where a waiting client stands: their booked time, or when a walk-in arrived. */
function queueTime(visit: Visit): number {
  const starts = openLines(visit).flatMap((line) => (line.starts_at ? [Date.parse(line.starts_at)] : []));
  const booked = visit.source === 'booked' && starts.length ? Math.min(...starts) : null;
  const at = visit.queue_at ? Date.parse(visit.queue_at) : (booked ?? Date.parse(visit.arrived_at ?? ''));
  return Number.isNaN(at) ? Number.MAX_SAFE_INTEGER : at;
}

export function queueOrder(visits: readonly Visit[]): Visit[] {
  return visits
    .filter((visit) => visit.status === 'arrived')
    .sort((a, b) => queueTime(a) - queueTime(b) || (a.token ?? 0) - (b.token ?? 0) || a.id.localeCompare(b.id));
}

/** Whom to suggest to a free person: who asked for them, else who they can serve next. */
export function nextClientFor(staffId: string, data: ScheduleData): Visit | null {
  const person = data.staff.find((row) => row.id === staffId);
  if (!person || person.left_on || !person.does_services) return null;
  const waiting = queueOrder(data.visits).map((visit) => ({ visit, line: openLines(visit).find((line) => line.status === 'pending') }));
  const asked = waiting.find(({ line }) => line?.requested && line.staff_id === staffId);
  const able = waiting.find(({ line }) =>
    line && (!line.staff_id || line.staff_id === staffId) && canDoService(person, line.service_id, data));
  return (asked ?? able)?.visit ?? null;
}

/**
 * Minutes until each waiting client can begin, rounded up to 5, by playing the queue
 * over the work already booked or running. Null when nobody able has room today.
 * Arrived bookings are placed before walk-ins, so a walk-in cannot take their time.
 * Rooms and chairs are not simulated.
 */
export function waitEstimates(data: ScheduleData, now: Date): Map<string, number | null> {
  const held = new Map<string, LineBlocks>();
  const staffOf = new Map<string, string | null>();
  for (const line of data.visits.filter(live).flatMap(openLines)) {
    held.set(line.id, lineBlocks(line, now));
    staffOf.set(line.id, line.staff_id);
  }
  const queue = queueOrder(data.visits);
  const hasTime = (visit: Visit) => openLines(visit).some((line) => line.starts_at);
  const result = new Map<string, number | null>();
  for (const visit of [...queue.filter(hasTime), ...queue.filter((row) => !hasTime(row))]) {
    const pending = openLines(visit).filter((line) => line.status === 'pending');
    for (const line of pending) held.delete(line.id);
    let ready = now.getTime();
    let first: number | null = null;
    for (const line of pending) {
      const earliest = Math.max(ready, line.starts_at ? Date.parse(line.starts_at) : ready);
      let best: { at: number; staffId: string } | null = null;
      for (const person of data.staff) {
        if (line.staff_id ? person.id !== line.staff_id : !canDoService(person, line.service_id, data)) continue;
        if (person.left_on || !person.does_services) continue;
        const busy = [...held].filter(([id]) => staffOf.get(id) === person.id).flatMap(([, blocks]) => blocks.staff);
        const at = firstGap({ ...line, staff_id: person.id }, earliest, busy, data);
        if (at !== null && (!best || at < best.at)) best = { at, staffId: person.id };
      }
      if (!best) {
        // Put their own bookings back, so later clients still see that time as taken.
        for (const own of pending) {
          held.set(own.id, lineBlocks(own, now));
          staffOf.set(own.id, own.staff_id);
        }
        first = null;
        break;
      }
      held.set(line.id, lineBlocks({ ...line, starts_at: iso(best.at) }));
      staffOf.set(line.id, best.staffId);
      first ??= best.at;
      ready = best.at + clientMinutes(line) * MINUTE;
    }
    result.set(visit.id, first === null ? null : Math.ceil((first - now.getTime()) / (5 * MINUTE)) * 5);
  }
  return result;
}

/** The first instant from `earliest`, today, when this person has room for the line. */
function firstGap(line: VisitLine, earliest: number, busy: Interval[], data: ScheduleData): number | null {
  const { open, breaks } = workingTime(earliest, line.staff_id, data);
  const away = data.blocks
    .filter((block) => !block.resource_id && (!block.staff_id || block.staff_id === line.staff_id))
    .map((block) => ({ start: Date.parse(block.starts_at), end: Date.parse(block.ends_at) }));
  const taken = [...busy, ...breaks, ...away];
  const today = businessDate(earliest, data);
  const candidates = [earliest, ...taken.map((part) => part.end), ...open.map((part) => part.start)]
    .filter((at) => at >= earliest)
    .sort((a, b) => a - b);
  for (const at of candidates) {
    const mine = lineBlocks({ ...line, starts_at: iso(at), started_at: null, status: 'pending' });
    if (!mine.client.every((part) => covered(part, open)) || anyOverlap(mine.staff, taken)) continue;
    return businessDate(at, data) === today ? at : null;
  }
  return null;
}
