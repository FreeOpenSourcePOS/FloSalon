/**
 * Opening hours, shifts, leave, blocked time and resources (docs/design/scheduler.md 3.3, 3.4 and 6.2).
 * Saving working time never moves or cancels a visit: the answer lists the visits that now clash.
 */
import { randomUUID } from 'node:crypto';
import { getDatabase, now, withTxn } from '../db';
import { OrderInputError } from './order-totals';
import { storeContext } from './store-context';
import { businessDateForInstant, dayBoundsInTimezone, instantForLocalTime } from '../../shared/business-date';
import { checkVisit } from '../../shared/scheduling';
import {
  BLOCK_KINDS, RESOURCE_KINDS,
  type BlockKind, type Clash, type OpeningHours, type Resource, type ScheduleData, type ShiftChange,
  type ShiftPattern, type StaffMember, type TimeBlock, type Visit, type VisitLine,
} from '../../shared/scheduling-types';
import { dayProblem, isWallTime, runsIntoNextDay, type DayHours } from '../../shared/working-time';

const DAY_MS = 86_400_000;
/** The settings screen lists two years of leave at once. */
const MAX_RANGE_DAYS = 800;
const MAX_LEAVE_DAYS = 366;
const SHORT_LIST = 10;

type StoredResource = Resource & { version: number };
type StoredBlock = TimeBlock & { reason: string | null };

export class StaleError extends Error {
  constructor(readonly current: unknown) { super('Changed by someone else'); }
}

const fail = (message: string, status = 400): never => { throw new OrderInputError(message, status); };
const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

function readDate(value: unknown): string {
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) fail('Dates must be in the form YYYY-MM-DD');
  return value as string;
}

/** `[start, end)` of a business day, as the instants are stored. */
function dayBounds(date: string): [string, string] {
  const ctx = storeContext();
  const [start, end] = dayBoundsInTimezone(date, ctx.timezone, ctx.businessDayStart)
    .map((sql) => new Date(`${sql.replace(' ', 'T')}Z`).toISOString());
  return [start, end];
}

// ── Reading ──────────────────────────────────────────────────────────────────

const readStaff = (): StaffMember[] => {
  const db = getDatabase();
  const overrides = db.prepare('SELECT staff_id, product_id, offered FROM staff_services').all() as
    { staff_id: string; product_id: string; offered: number }[];
  return (db.prepare('SELECT id, name, does_services, category_ids, left_on FROM staff ORDER BY sort_order, name').all() as any[])
    .map((row) => ({
      id: row.id,
      name: row.name,
      does_services: !!row.does_services,
      category_ids: row.category_ids ? JSON.parse(row.category_ids) : [],
      services: overrides.filter((own) => own.staff_id === row.id).map((own) => ({ service_id: own.product_id, offered: !!own.offered })),
      left_on: row.left_on,
    }));
};

const presentResource = (row: any): StoredResource => ({
  id: row.id, name: row.name, kind: row.kind, group_name: row.group_name, capacity: row.capacity,
  is_active: !!row.is_active, sort_order: row.sort_order, version: row.version,
});

const readResources = () => getDatabase().prepare('SELECT * FROM resources ORDER BY sort_order, name').all().map(presentResource);

/** All seven weekdays; one without a row is open 09:00 to 21:00. */
function readHours(): OpeningHours[] {
  const rows = getDatabase().prepare('SELECT * FROM opening_hours').all() as any[];
  return Array.from({ length: 7 }, (_, weekday) => {
    const row = rows.find((found) => found.weekday === weekday);
    return { weekday, opens: row?.opens ?? '09:00', closes: row?.closes ?? '21:00', closed: !!row?.closed };
  });
}

const readPatterns = (staffId?: string): ShiftPattern[] => (getDatabase()
  .prepare(`SELECT * FROM shift_patterns ${staffId ? 'WHERE staff_id = ?' : ''} ORDER BY staff_id, weekday`)
  .all(...(staffId ? [staffId] : [])) as any[])
  .map((row) => ({ ...row, breaks: JSON.parse(row.breaks) }));

const presentChange = (row: any): ShiftChange => ({ ...row, off: !!row.off, breaks: JSON.parse(row.breaks) });

const readChanges = (from: string, to: string) => (getDatabase()
  .prepare('SELECT * FROM shift_changes WHERE date BETWEEN ? AND ? ORDER BY date, staff_id').all(from, to) as any[])
  .map(presentChange);

const BLOCK_FIELDS = 'id, kind, staff_id, resource_id, starts_at, ends_at, reason';

const readBlocks = (from: string, to: string) => getDatabase()
  .prepare(`SELECT ${BLOCK_FIELDS} FROM time_blocks WHERE ends_at > ? AND starts_at < ? ORDER BY starts_at, id`)
  .all(dayBounds(from)[0], dayBounds(to)[1]) as StoredBlock[];

/** Adds the business dates a block covers, so that screens need no time zone arithmetic. */
function presentBlock(block: StoredBlock) {
  const ctx = storeContext();
  const dateOf = (ms: number) => businessDateForInstant({ instant: new Date(ms), timezone: ctx.timezone, startTime: ctx.businessDayStart });
  const first_date = dateOf(Date.parse(block.starts_at));
  const last_date = dateOf(Date.parse(block.ends_at) - 1);
  const whole_day = block.starts_at === dayBounds(first_date)[0] && block.ends_at === dayBounds(last_date)[1];
  return { ...block, first_date, last_date, whole_day };
}

function readVisits(from: string, to: string): Visit[] {
  const db = getDatabase();
  const visits = db.prepare(`SELECT id, customer_id, status, source, token, arrived_at, queue_at FROM appointments
    WHERE business_date BETWEEN ? AND ? ORDER BY starts_at, created_at`).all(from, to) as Omit<Visit, 'lines'>[];
  const lines = db.prepare(`SELECT l.appointment_id, l.id, l.product_id AS service_id, l.staff_id, l.requested, l.resource_id,
      l.starts_at, l.duration, l.processing, l.finishing, l.cleanup, l.status, l.started_at, l.done_at
    FROM appointment_services l JOIN appointments a ON a.id = l.appointment_id
    WHERE a.business_date BETWEEN ? AND ? ORDER BY l.sort_order`).all(from, to) as (VisitLine & { appointment_id: string })[];
  const byVisit = new Map<string, VisitLine[]>();
  for (const { appointment_id, ...line } of lines) {
    const own = byVisit.get(appointment_id) ?? [];
    own.push({ ...line, requested: !!line.requested });
    byVisit.set(appointment_id, own);
  }
  return visits.map((visit) => ({ ...visit, lines: byVisit.get(visit.id) ?? [] }));
}

/**
 * Everything shared/scheduling.ts reads for the business dates `from` to `to`, with a day either side
 * for work that runs past midnight.
 */
export function scheduleData(from: string, to: string): ScheduleData {
  const ctx = storeContext();
  const first = addDays(from, -1);
  const last = addDays(to, 1);
  return {
    timezone: ctx.timezone,
    business_day_start: ctx.businessDayStart,
    staff: readStaff(),
    services: getDatabase().prepare("SELECT id, category_id FROM products WHERE kind = 'service'").all() as ScheduleData['services'],
    resources: readResources(),
    opening_hours: readHours(),
    shift_patterns: readPatterns(),
    shift_changes: readChanges(first, last),
    blocks: readBlocks(first, last),
    visits: readVisits(first, last),
  };
}

/** `ownStaffId` limits shifts and blocks to that person's own, and keeps other reasons to the desk. */
export function getSchedule(query: Record<string, unknown>, ownStaffId?: string) {
  const ctx = storeContext();
  const from = readDate(query.from);
  const to = readDate(query.to);
  if (from > to) fail('from must not be after to');
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS >= MAX_RANGE_DAYS) fail('The date range is too long');
  const mine = <T extends { staff_id: string | null }>(rows: T[]) => (ownStaffId ? rows.filter((row) => row.staff_id === ownStaffId) : rows);
  const blocks = readBlocks(from, to)
    .filter((block) => !ownStaffId || block.staff_id === ownStaffId || (!block.staff_id && !block.resource_id))
    .map((block) => (ownStaffId && block.staff_id !== ownStaffId ? { ...block, reason: null } : block));
  return {
    from, to, today: ctx.today, timezone: ctx.timezone, business_day_start: ctx.businessDayStart,
    staff: readStaff(),
    resources: readResources(),
    opening_hours: readHours(),
    shift_patterns: mine(readPatterns()),
    shift_changes: mine(readChanges(from, to)),
    blocks: blocks.map(presentBlock),
  };
}

// ── Visits that need attention ───────────────────────────────────────────────

const OPEN_VISITS = "('booked', 'confirmed', 'arrived', 'in_service')";

/** Upcoming visits with a clash that `wanted` picks. Only reads. */
function affected(wanted: (clash: Clash, line: VisitLine, date: string) => boolean) {
  const db = getDatabase();
  const { today } = storeContext();
  const rows = db.prepare(`SELECT a.id, a.business_date, COALESCE(c.name, a.customer_name) AS customer_name
    FROM appointments a LEFT JOIN customers c ON c.id = a.customer_id
    WHERE a.business_date >= ? AND a.status IN ${OPEN_VISITS} ORDER BY a.business_date, a.starts_at`)
    .all(today) as { id: string; business_date: string; customer_name: string }[];
  if (!rows.length) return { count: 0, visits: [] };
  const data = scheduleData(today, rows[rows.length - 1].business_date);
  const byId = new Map(data.visits.map((visit) => [visit.id, visit]));
  const names = new Map(data.staff.map((person) => [person.id, person.name]));
  const found = rows.flatMap((row) => {
    const visit = byId.get(row.id)!;
    // Only a shared resource makes other visits matter, and comparing everything with everything is slow.
    const used = new Set(visit.lines.flatMap((line) => line.resource_id ?? []));
    const others = used.size ? data.visits.filter((other) => other.lines.some((line) => used.has(line.resource_id!))) : [];
    const { clashes } = checkVisit(visit, { ...data, visits: [visit, ...others.filter((other) => other.id !== visit.id)] }, new Date());
    const lines = visit.lines.filter((line) => clashes.some((clash) => clash.line === line.id && wanted(clash, line, row.business_date)));
    if (!lines.length) return [];
    return [{
      id: row.id,
      business_date: row.business_date,
      starts_at: lines[0].starts_at,
      customer_name: row.customer_name,
      staff_name: (lines[0].staff_id && names.get(lines[0].staff_id)) || null,
    }];
  });
  return { count: found.length, visits: found.slice(0, SHORT_LIST) };
}

const offHours = (clash: Clash) => clash.type === 'outside_hours' || clash.type === 'on_break';

// ── Hours and shifts ─────────────────────────────────────────────────────────

const object = (value: unknown): any => (value && typeof value === 'object' ? value : {});

export function saveOpeningHours(input: unknown) {
  const rows = object(input).hours;
  if (!Array.isArray(rows) || !rows.length) return fail('hours is required');
  const days = rows.map((row) => {
    const { weekday, opens, closes, closed } = object(row);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) fail('weekday must be 0 to 6');
    if (!isWallTime(opens) || !isWallTime(closes)) fail('Times must be in the form HH:MM');
    if (!closed && opens === closes) fail('Opening and closing time cannot be the same');
    return { weekday, opens, closes, closed: closed ? 1 : 0 };
  });
  if (new Set(days.map((day) => day.weekday)).size !== days.length) fail('Each weekday can appear once');
  withTxn(() => {
    const save = getDatabase().prepare(`INSERT INTO opening_hours (weekday, opens, closes, closed) VALUES (@weekday, @opens, @closes, @closed)
      ON CONFLICT (weekday) DO UPDATE SET opens = @opens, closes = @closes, closed = @closed`);
    days.forEach((day) => save.run(day));
  });
  return { opening_hours: readHours(), affected: affected((clash) => clash.type === 'outside_hours') };
}

function requireStaff(id: string): void {
  if (!getDatabase().prepare('SELECT 1 FROM staff WHERE id = ? AND left_on IS NULL').get(id)) fail('Staff member not found', 404);
}

const PROBLEMS = {
  same_times: 'Start and end cannot be the same time',
  break_outside: 'A break must be inside the working hours',
  break_overlap: 'Breaks cannot overlap',
} as const;

function readDay(input: unknown): DayHours {
  const { starts, ends, breaks = [] } = object(input);
  if (!Array.isArray(breaks) || breaks.length > 10) return fail('breaks must be a short list');
  const day = { starts, ends, breaks: breaks.map((pause) => ({ starts: object(pause).starts, ends: object(pause).ends })) };
  if (![day, ...day.breaks].every((span) => isWallTime(span.starts) && isWallTime(span.ends))) fail('Times must be in the form HH:MM');
  const problem = dayProblem(day);
  return problem ? fail(PROBLEMS[problem]) : day;
}

/** An empty list removes the pattern: the person then works the opening hours. */
export function saveWeek(staffId: string, input: unknown) {
  const rows = object(input).days;
  if (!Array.isArray(rows)) return fail('days is required');
  const days = rows.map((row) => {
    const weekday = object(row).weekday;
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) fail('weekday must be 0 to 6');
    return { weekday: weekday as number, ...readDay(row) };
  });
  if (new Set(days.map((day) => day.weekday)).size !== days.length) fail('Each weekday can appear once');
  if (runsIntoNextDay(days).length) fail("Overnight hours overlap the next day's hours");
  withTxn(() => {
    requireStaff(staffId);
    const db = getDatabase();
    db.prepare('DELETE FROM shift_patterns WHERE staff_id = ?').run(staffId);
    const add = db.prepare('INSERT INTO shift_patterns (staff_id, weekday, starts, ends, breaks) VALUES (?, ?, ?, ?, ?)');
    days.forEach((day) => add.run(staffId, day.weekday, day.starts, day.ends, JSON.stringify(day.breaks)));
  });
  return {
    shift_patterns: readPatterns(staffId),
    affected: affected((clash, line) => line.staff_id === staffId && offHours(clash)),
  };
}

const affectedDay = (staffId: string, date: string) =>
  affected((clash, line, business) => line.staff_id === staffId && business === date && offHours(clash));

export function saveDayChange(staffId: string, dateParam: string, input: unknown) {
  const date = readDate(dateParam);
  const off = object(input).off === true;
  const day = off ? null : readDay(input);
  withTxn(() => {
    requireStaff(staffId);
    getDatabase().prepare(`INSERT OR REPLACE INTO shift_changes (staff_id, date, off, starts, ends, breaks) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(staffId, date, off ? 1 : 0, day?.starts ?? null, day?.ends ?? null, JSON.stringify(day?.breaks ?? []));
  });
  return { shift_change: readChanges(date, date).find((row) => row.staff_id === staffId)!, affected: affectedDay(staffId, date) };
}

export function removeDayChange(staffId: string, dateParam: string) {
  const date = readDate(dateParam);
  if (!getDatabase().prepare('DELETE FROM shift_changes WHERE staff_id = ? AND date = ?').run(staffId, date).changes) {
    fail('Change not found', 404);
  }
  return { affected: affectedDay(staffId, date) };
}

// ── Leave, closed days and blocked time ──────────────────────────────────────

function instant(date: string, time: string): string {
  const found = instantForLocalTime(date, time, storeContext().timezone);
  return found ? found.toISOString() : fail('This time is skipped when the clocks change');
}

/** Whole business days from `date` to `end_date`, or part of one day between two wall times. */
function readSpan(body: any): { starts_at: string; ends_at: string } {
  const date = readDate(body.date);
  const end = body.end_date ? readDate(body.end_date) : date;
  if (end < date) fail('The last day cannot be before the first');
  if ((Date.parse(end) - Date.parse(date)) / DAY_MS >= MAX_LEAVE_DAYS) fail('The date range is too long');
  if (!body.start_time && !body.end_time) return { starts_at: dayBounds(date)[0], ends_at: dayBounds(end)[1] };
  if (end !== date) fail('Part of a day must be on one date');
  const { start_time: from, end_time: to } = body;
  if (!isWallTime(from) || !isWallTime(to) || from === to) return fail('Times must be two different times in the form HH:MM');
  // A time before the business day starts is after midnight.
  const day = from < storeContext().businessDayStart ? addDays(date, 1) : date;
  return { starts_at: instant(day, from), ends_at: instant(to > from ? day : addDays(day, 1), to) };
}

function readBlock(input: unknown) {
  const body = object(input);
  const kind = body.kind as BlockKind;
  if (!BLOCK_KINDS.includes(kind)) fail(`kind must be one of: ${BLOCK_KINDS.join(', ')}`);
  const staff_id: string | null = body.staff_id || null;
  const resource_id: string | null = body.resource_id || null;
  if (kind === 'closed' && (staff_id || resource_id || body.start_time)) fail('A closed day is for the whole salon and whole days');
  if (kind === 'leave' && (!staff_id || resource_id)) fail('Choose a staff member');
  if ((kind === 'break' || kind === 'blocked') && !staff_id === !resource_id) fail('Choose a staff member or a resource');
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length > 200) fail('Reason is too long');
  return { kind, staff_id, resource_id, reason: reason || null, ...readSpan(body) };
}

const readOneBlock = (id: string) =>
  getDatabase().prepare(`SELECT ${BLOCK_FIELDS} FROM time_blocks WHERE id = ?`).get(id) as StoredBlock | undefined;

export function saveBlock(input: unknown, userId: string, id?: string) {
  const block = { id: id ?? randomUUID(), ...readBlock(input) };
  withTxn(() => {
    const db = getDatabase();
    if (id && !readOneBlock(id)) fail('Entry not found', 404);
    if (block.staff_id) requireStaff(block.staff_id);
    if (block.resource_id && !db.prepare('SELECT 1 FROM resources WHERE id = ?').get(block.resource_id)) fail('Resource not found', 404);
    if (db.prepare(`SELECT 1 FROM time_blocks WHERE kind = @kind AND staff_id IS @staff_id AND resource_id IS @resource_id
      AND id != @id AND starts_at < @ends_at AND ends_at > @starts_at`).get(block)) fail('This overlaps an entry that is already there');
    if (id) {
      db.prepare(`UPDATE time_blocks SET kind = @kind, staff_id = @staff_id, resource_id = @resource_id, starts_at = @starts_at,
        ends_at = @ends_at, reason = @reason WHERE id = @id`).run(block);
    } else {
      db.prepare(`INSERT INTO time_blocks (id, kind, staff_id, resource_id, starts_at, ends_at, reason, created_by)
        VALUES (@id, @kind, @staff_id, @resource_id, @starts_at, @ends_at, @reason, @userId)`).run({ ...block, userId });
    }
  });
  return { block: presentBlock(readOneBlock(block.id)!), affected: affected((clash) => clash.with === block.id) };
}

export function removeBlock(id: string) {
  if (!getDatabase().prepare('DELETE FROM time_blocks WHERE id = ?').run(id).changes) fail('Entry not found', 404);
  return { removed: true };
}

// ── Resources ────────────────────────────────────────────────────────────────

function readResource(id: string): StoredResource {
  const row = getDatabase().prepare('SELECT * FROM resources WHERE id = ?').get(id);
  return row ? presentResource(row) : fail('Resource not found', 404);
}

function readResourceInput(input: unknown) {
  const body = object(input);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 100) fail('Name is required, up to 100 characters');
  if (!RESOURCE_KINDS.includes(body.kind)) fail(`kind must be one of: ${RESOURCE_KINDS.join(', ')}`);
  const group = typeof body.group_name === 'string' ? body.group_name.trim() : '';
  if (group.length > 100) fail('Group is too long');
  if (!Number.isInteger(body.capacity) || body.capacity < 1 || body.capacity > 100) fail('Capacity must be 1 to 100');
  // Services ask for a group, so a resource without one could never be booked.
  return { name, kind: body.kind as string, group_name: group || name, capacity: body.capacity as number, is_active: body.is_active === false ? 0 : 1 };
}

/** Services keep asking for the group after its last resource is renamed, or stop when it is gone. */
function followGroup(from: string, to: string | null): void {
  const db = getDatabase();
  if (db.prepare('SELECT 1 FROM resources WHERE group_name = ?').get(from)) return;
  db.prepare('UPDATE products SET resource_group = ?, updated_at = ? WHERE resource_group = ?').run(to, now(), from);
}

const affectedResource = (id: string) =>
  affected((clash) => clash.with === id && (clash.type === 'resource_full' || clash.type === 'resource_out_of_use'));

export function createResource(input: unknown) {
  const values = { id: randomUUID(), ...readResourceInput(input), at: now() };
  getDatabase().prepare(`INSERT INTO resources (id, name, kind, group_name, capacity, is_active, sort_order, created_at, updated_at)
    VALUES (@id, @name, @kind, @group_name, @capacity, @is_active, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM resources), @at, @at)`)
    .run(values);
  return { resource: readResource(values.id) };
}

export function updateResource(id: string, input: unknown) {
  withTxn(() => {
    const old = readResource(id);
    if (object(input).version !== old.version) throw new StaleError(old);
    const values = { id, ...readResourceInput(input), at: now() };
    getDatabase().prepare(`UPDATE resources SET name = @name, kind = @kind, group_name = @group_name, capacity = @capacity,
      is_active = @is_active, version = version + 1, updated_at = @at WHERE id = @id`).run(values);
    followGroup(old.group_name, values.group_name);
  });
  return { resource: readResource(id), affected: affectedResource(id) };
}

/** A resource that visits or blocked time refer to is switched off, not deleted. */
export function removeResource(id: string) {
  const switchedOff = withTxn(() => {
    const old = readResource(id);
    const db = getDatabase();
    const used = db.prepare(`SELECT 1 WHERE EXISTS (SELECT 1 FROM appointment_services WHERE resource_id = ?)
      OR EXISTS (SELECT 1 FROM time_blocks WHERE resource_id = ?)`).get(id, id);
    if (used) {
      db.prepare('UPDATE resources SET is_active = 0, version = version + 1, updated_at = ? WHERE id = ?').run(now(), id);
    } else {
      db.prepare('DELETE FROM resources WHERE id = ?').run(id);
      followGroup(old.group_name, null);
    }
    return !!used;
  });
  return { switched_off: switchedOff, affected: affectedResource(id) };
}
