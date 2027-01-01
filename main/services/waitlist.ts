/**
 * The waitlist (docs/design/daily-running.md 3): entries, the times that would do for one, and who fits a time that
 * came free. Nothing is booked from here; saveAppointment() marks an entry booked.
 */
import { randomUUID } from 'node:crypto';
import {
  WAITLIST_LIMITS, type Opening, type WaitlistEntry, type WaitlistStatus,
} from '../../shared/daily-types';
import { canDoService, lineBlocks, openingWindow } from '../../shared/scheduling';
import type { ScheduleData } from '../../shared/scheduling-types';
import { instantForLocalTime } from '../../shared/business-date';
import { getDatabase, now, withTxn } from '../db';
import { readCustomer } from './appointments';
import { addDays, dayBounds, newestMessages, readDate, readInstant } from './client-messages';
import { scheduleData, StaleError } from './schedule';
import { storeContext } from './store-context';
import { clearPlan, dateOf, object, text } from './visit-draft';
import { fail } from './visit-errors';
import { localTime, minutesOf, type LineInput, type PlanRequest } from './visit-plan';

const STEP_MS = 15 * 60_000;
const MINUTE_MS = 60_000;
const OPENINGS_A_DAY = 3;
/** Times offered for one day are at least this far apart, so that they are a real choice. */
const APART_MS = 60 * MINUTE_MS;
const DONE_LIST_DAYS = 14;
const MAX_NOTE = 500;

interface Row {
  id: string;
  /** 1 when it was booked and that appointment still stands. */
  has_visit: number;
  version: number;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  service_ids: string;
  staff_id: string | null;
  date_from: string;
  date_to: string;
  time_from: string | null;
  time_to: string | null;
  note: string | null;
  status: WaitlistStatus;
  appointment_id: string | null;
  created_at: string;
}

/** Name and phone come from the client card while it exists, else from the copy in the entry. */
const SELECT = `SELECT w.id, w.version, c.id AS customer_id, COALESCE(c.name, w.customer_name) AS customer_name,
    CASE WHEN c.id IS NULL THEN w.customer_phone ELSE c.phone END AS customer_phone, w.service_ids, w.staff_id,
    w.date_from, w.date_to, w.time_from, w.time_to, w.note, w.status, w.appointment_id, w.created_at,
    EXISTS (SELECT 1 FROM appointments a WHERE a.id = w.appointment_id AND a.status NOT IN ('cancelled', 'no_show')) AS has_visit
  FROM waitlist w LEFT JOIN customers c ON c.id = w.customer_id`;

const readEntry = (id: string): Row =>
  (getDatabase().prepare(`${SELECT} WHERE w.id = ?`).get(id) as Row | undefined) ?? fail('Waitlist entry not found', 404);

const idsOf = (row: Pick<Row, 'service_ids'>): string[] => JSON.parse(row.service_ids);

interface Service {
  id: string;
  name: string;
  available: number;
  service_duration_minutes: number | null;
  processing_minutes: number | null;
  finishing_minutes: number | null;
}

/** Also the deleted ones, since an entry may still name them. */
function servicesOf(ids: string[]): Map<string, Service> {
  const rows = getDatabase().prepare(`SELECT id, name, service_duration_minutes, processing_minutes, finishing_minutes,
      (kind = 'service' AND sells IS NULL AND is_active = 1 AND deleted_at IS NULL) AS available
    FROM products WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)) as Service[];
  return new Map(rows.map((row) => [row.id, row]));
}

function present(rows: Row[]): WaitlistEntry[] {
  const services = servicesOf(rows.flatMap(idsOf));
  const staff = new Map((getDatabase().prepare('SELECT id, name FROM staff').all() as { id: string; name: string }[])
    .map((row) => [row.id, row.name]));
  const messages = newestMessages('waitlist', 'waitlist_id', rows.map((row) => row.id));
  const { today } = storeContext();
  return rows.map(({ service_ids, has_visit, ...row }) => ({
    ...row,
    services: idsOf({ service_ids }).map((id) => ({ id, name: services.get(id)?.name ?? '', available: !!services.get(id)?.available })),
    staff_name: (row.staff_id && staff.get(row.staff_id)) || null,
    can_reopen: row.status !== 'waiting' && !has_visit,
    passed: row.status === 'waiting' && row.date_to < today,
    message: messages.get(row.id) ?? null,
  }));
}

const answer = (id: string) => ({ entry: present([readEntry(id)])[0] });

export function listWaitlist() {
  const { today } = storeContext();
  const since = dayBounds(addDays(today, -DONE_LIST_DAYS))[0];
  const rows = getDatabase().prepare(`${SELECT} WHERE w.status = 'waiting' OR w.updated_at >= ?
    ORDER BY w.status != 'waiting', w.created_at, w.rowid`).all(since) as Row[];
  return { entries: present(rows), today };
}

// ── Saving ───────────────────────────────────────────────────────────────────

/** What was chosen before stays acceptable, even when it is gone by now. */
function readServices(value: unknown, before: string[]): string[] {
  if (!Array.isArray(value) || !value.length || value.length > WAITLIST_LIMITS.maxServices
    || !value.every((id) => typeof id === 'string')) {
    return fail(`Choose 1 to ${WAITLIST_LIMITS.maxServices} services`);
  }
  const found = servicesOf(value);
  if (!value.every((id) => before.includes(id) || found.get(id)?.available)) fail('Service not found');
  return value;
}

function readStaffId(value: unknown, before: string | null): string | null {
  if (value === null || value === undefined) return null;
  if (value === before) return before;
  const known = typeof value === 'string'
    && getDatabase().prepare('SELECT 1 FROM staff WHERE id = ? AND does_services = 1 AND left_on IS NULL').get(value);
  return known ? value as string : fail('Choose an active staff member');
}

function readDates(from: unknown, to: unknown, old?: Row) {
  const dates = { date_from: readDate(from), date_to: readDate(to) };
  // An entry whose dates have passed can still be changed in other ways.
  if (old && old.date_from === dates.date_from && old.date_to === dates.date_to) return dates;
  const { today } = storeContext();
  if (dates.date_from > dates.date_to) fail('The last day cannot be before the first');
  if (dates.date_to < today) fail('The last day has passed');
  if (dates.date_to > addDays(today, WAITLIST_LIMITS.maxDaysAhead)) fail(`Choose a day within ${WAITLIST_LIMITS.maxDaysAhead} days`);
  return dates;
}

function readTimes(from: unknown, to: unknown) {
  if ((from === null || from === undefined) && (to === null || to === undefined)) return { time_from: null, time_to: null };
  const wall = (value: unknown) => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (!wall(from) || !wall(to)) fail('Give both times in the form HH:MM, or neither');
  if ((from as string) > (to as string)) fail('The last time cannot be before the first');
  return { time_from: from as string, time_to: to as string };
}

/** What the entry would hold: what was sent, over what it holds now. */
function readRequest(input: unknown, old?: Row) {
  const body = object(input);
  const pick = (key: keyof Row) => (body[key] === undefined ? old?.[key] : body[key]);
  const before = old ? idsOf(old) : [];
  return {
    ...readCustomer(body, old as Parameters<typeof readCustomer>[1]),
    service_ids: JSON.stringify(readServices(body.service_ids === undefined ? before : body.service_ids, before)),
    staff_id: readStaffId(body.staff_id === undefined ? old?.staff_id : body.staff_id, old?.staff_id ?? null),
    ...readDates(pick('date_from'), pick('date_to'), old),
    ...readTimes(pick('time_from'), pick('time_to')),
    note: body.note === undefined ? old?.note ?? null : text(body.note, 'Note', MAX_NOTE),
  };
}

export function createEntry(input: unknown, userId: string) {
  const id = randomUUID();
  withTxn(() => {
    getDatabase().prepare(`INSERT INTO waitlist (id, customer_id, customer_name, customer_phone, service_ids, staff_id, date_from,
        date_to, time_from, time_to, note, created_by, created_at, updated_at)
      VALUES (@id, @customer_id, @customer_name, @customer_phone, @service_ids, @staff_id, @date_from,
        @date_to, @time_from, @time_to, @note, @userId, @at, @at)`).run({ id, ...readRequest(input), userId, at: now() });
  });
  return answer(id);
}

function requireVersion(row: Row, input: unknown): void {
  if (object(input).version !== row.version) throw new StaleError(present([row])[0]);
}

export function updateEntry(id: string, input: unknown) {
  withTxn(() => {
    const row = readEntry(id);
    requireVersion(row, input);
    if (row.status !== 'waiting') fail('Only a waiting entry can be changed', 409);
    getDatabase().prepare(`UPDATE waitlist SET customer_id = @customer_id, customer_name = @customer_name,
        customer_phone = @customer_phone, service_ids = @service_ids, staff_id = @staff_id, date_from = @date_from,
        date_to = @date_to, time_from = @time_from, time_to = @time_to, note = @note, version = version + 1, updated_at = @at
      WHERE id = @id`).run({ id, ...readRequest(input, row), at: now() });
  });
  return answer(id);
}

function setStatus(id: string, input: unknown, status: 'waiting' | 'closed') {
  withTxn(() => {
    const row = readEntry(id);
    if (row.status === status) return;
    requireVersion(row, input);
    if (status === 'closed' && row.status === 'booked') fail('This entry is already booked', 409);
    if (status === 'waiting' && row.has_visit) fail('Cancel the appointment before putting this client back on the waitlist', 409);
    getDatabase().prepare('UPDATE waitlist SET status = ?, appointment_id = NULL, version = version + 1, updated_at = ? WHERE id = ?')
      .run(status, now(), id);
  });
  return answer(id);
}

export const closeEntry = (id: string, input: unknown) => setStatus(id, input, 'closed');
export const reopenEntry = (id: string, input: unknown) => setStatus(id, input, 'waiting');

// ── Finding a time ───────────────────────────────────────────────────────────

type Span = { start: number; end: number };

/** The schedule with only the visits that touch one business day, so that each step compares little. */
function dayData(data: ScheduleData, spans: Map<string, Span>, date: string): ScheduleData {
  const [start, end] = dayBounds(date).map((at) => Date.parse(at));
  const touches = (id: string) => {
    const span = spans.get(id);
    return !!span && span.start < end + 86_400_000 && span.end > start;
  };
  return { ...data, visits: data.visits.filter((visit) => touches(visit.id)) };
}

function visitSpans(data: ScheduleData): Map<string, Span> {
  return new Map(data.visits.map((visit) => {
    const blocks = visit.lines.flatMap((line) => lineBlocks(line).resource);
    return [visit.id, { start: Math.min(...blocks.map((part) => part.start)), end: Math.max(...blocks.map((part) => part.end)) }];
  }));
}

/** Quarter hours of a business day within opening hours and the wanted times, from now. */
function startsOn(date: string, data: ScheduleData, entry: Row, from: number): number[] {
  const found = new Set<number>();
  // Opening hours that run past midnight, or begin before the business day does, belong to a neighbouring date.
  for (const day of [addDays(date, -1), date, addDays(date, 1)]) {
    for (const open of openingWindow(day, data)) {
      for (let at = Math.ceil(Math.max(open.start, from) / STEP_MS) * STEP_MS; at < open.end; at += STEP_MS) found.add(at);
    }
  }
  return [...found].sort((a, b) => a - b).filter((at) => {
    const startsAt = new Date(at).toISOString();
    if (dateOf(startsAt, data) !== date) return false;
    const time = localTime(startsAt, data.timezone).slice(11);
    return !entry.time_from || (time >= entry.time_from && time <= entry.time_to!);
  });
}

/**
 * Says quickly that a start is hopeless: everyone who could take the first service has work or time off then.
 * The full test still judges every start that passes.
 */
function allBusy(data: ScheduleData, wanted: string | null): (at: number) => boolean {
  const people = data.staff.filter((person) => (wanted ? person.id === wanted : person.does_services && !person.left_on));
  const lines = data.visits.filter((visit) => visit.status !== 'cancelled' && visit.status !== 'no_show').flatMap((visit) => visit.lines);
  const now = new Date();
  const busy = people.map((person) => [
    ...lines.filter((line) => line.staff_id === person.id).flatMap((line) => lineBlocks(line, now).staff),
    ...data.blocks.filter((block) => !block.resource_id && (block.staff_id === person.id || !block.staff_id))
      .map((block) => ({ start: Date.parse(block.starts_at), end: Date.parse(block.ends_at) })),
  ]);
  return (at) => busy.every((parts) => parts.some((part) => part.start <= at && at < part.end));
}

export function openingsFor(id: string): { openings: Opening[] } {
  const entry = readEntry(id);
  if (entry.status !== 'waiting') fail('This entry is no longer waiting', 409);
  const ids = idsOf(entry);
  const services = servicesOf(ids);
  if (!ids.every((service) => services.get(service)?.available)) fail('A service of this entry is no longer offered', 409);

  const { today } = storeContext();
  const first = entry.date_from > today ? entry.date_from : today;
  const furthest = addDays(first, WAITLIST_LIMITS.searchDays - 1);
  const last = entry.date_to < furthest ? entry.date_to : furthest;
  if (first > last) return { openings: [] };
  const data = scheduleData(first, last);
  // Nothing will do for someone who has left or no longer takes clients.
  if (entry.staff_id && !data.staff.some((person) => person.id === entry.staff_id && person.does_services && !person.left_on)) {
    return { openings: [] };
  }
  const names = new Map(data.staff.map((person) => [person.id, person.name]));
  const spans = visitSpans(data);
  const now = new Date();
  const visit: PlanRequest['visit'] = {
    id: randomUUID(), customer_id: entry.customer_id, status: 'booked', source: 'booked', token: null, arrived_at: null,
  };
  const inputs: LineInput[] = ids.map((service_id) => ({ service_id, staff_id: entry.staff_id ?? 'any' }));

  const openings: Opening[] = [];
  for (let date = first; date <= last && openings.length < WAITLIST_LIMITS.openings; date = addDays(date, 1)) {
    const starts = startsOn(date, data, entry, now.getTime());
    if (!starts.length) continue;
    const day = dayData(data, spans, date);
    const hopeless = allBusy(day, entry.staff_id);
    let found = 0;
    let next = 0;
    for (const at of starts) {
      if (found === OPENINGS_A_DAY || openings.length === WAITLIST_LIMITS.openings) break;
      if (at < next || hopeless(at)) continue;
      const startsAt = new Date(at).toISOString();
      const plan = clearPlan({ visit, inputs, saved: [], startsAt, data: day, now });
      if (!plan) continue;
      found++;
      next = at + APART_MS;
      openings.push({
        starts_at: startsAt,
        local_start: localTime(startsAt, data.timezone),
        business_date: date,
        staff_names: plan.lines.map((line) => (line.staff_id && names.get(line.staff_id)) || null),
      });
    }
  }
  return { openings };
}

// ── A time that came free ────────────────────────────────────────────────────

/** Minutes the client is there for these services with this person, at the usual lengths. */
function clientTime(ids: string[], staffId: string | null, services: Map<string, Service>, own: Map<string, number>): number {
  return ids.reduce((sum, id) => {
    const service = services.get(id)!;
    const active = own.get(`${staffId}|${id}`) ?? minutesOf(service.service_duration_minutes);
    return sum + active + minutesOf(service.processing_minutes) + minutesOf(service.finishing_minutes);
  }, 0);
}

/** The first start from `from` on that is inside the entry's times, or null. */
function firstStart(entry: Row, from: number, timezone: string): number | null {
  if (!entry.time_from) return from;
  const [date, time] = localTime(new Date(from).toISOString(), timezone).split('T');
  if (time > entry.time_to!) return null;
  if (time >= entry.time_from) return from;
  return instantForLocalTime(date, entry.time_from, timezone)?.getTime() ?? null;
}

export function matchesFor(query: Record<string, unknown>): { entries: WaitlistEntry[] } {
  const startsAt = Date.parse(readInstant(query.starts_at, 'starts_at'));
  const minutes = Number(query.minutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) fail('minutes must be a whole number from 1 to 1440');
  const staffId = typeof query.staff_id === 'string' && query.staff_id ? query.staff_id : null;
  const ctx = storeContext();
  const settings = { timezone: ctx.timezone, business_day_start: ctx.businessDayStart };
  const from = Math.max(startsAt, Date.now());
  const until = startsAt + minutes * MINUTE_MS;

  const db = getDatabase();
  const rows = db.prepare(`${SELECT} WHERE w.status = 'waiting' AND (? IS NULL OR w.staff_id IS NULL OR w.staff_id = ?)
    ORDER BY w.created_at, w.rowid`).all(staffId, staffId) as Row[];
  const services = servicesOf(rows.flatMap(idsOf));
  const data = scheduleData(ctx.today, ctx.today);
  const able = data.staff.filter((one) => one.does_services && !one.left_on);
  const own = new Map((db.prepare(`SELECT staff_id, product_id, duration_minutes FROM staff_services
    WHERE offered = 1 AND duration_minutes IS NOT NULL`).all() as { staff_id: string; product_id: string; duration_minutes: number }[])
    .map((row) => [`${row.staff_id}|${row.product_id}`, row.duration_minutes]));

  const fits = rows.filter((entry) => {
    const ids = idsOf(entry);
    const wanted = staffId ?? entry.staff_id;
    const people = wanted ? able.filter((one) => one.id === wanted) : able;
    if (!ids.every((id) => services.get(id)?.available && people.some((one) => canDoService(one, id, data)))) return false;
    const start = firstStart(entry, from, ctx.timezone);
    if (start === null) return false;
    const date = dateOf(new Date(start).toISOString(), settings);
    return date >= entry.date_from && date <= entry.date_to
      && start + clientTime(ids, wanted, services, own) * MINUTE_MS <= until;
  });
  return { entries: present(fits) };
}
