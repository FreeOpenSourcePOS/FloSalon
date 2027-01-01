/**
 * Repeat bookings (docs/design/daily-running.md 2): booking many visits at once, and changing or cancelling
 * "this and later ones". Each date becomes a plan. `judge` answers the check, and saving asks it too before
 * it writes the plans through saveAppointment(), all in one transaction.
 */
import { randomUUID } from 'node:crypto';
import { getDatabase, now, withTxn } from '../db';
import {
  REPEAT_LIMITS, type RepeatRequest, type SeriesCheckAnswer, type SeriesDate, type SeriesResult,
} from '../../shared/daily-types';
import type { Visit } from '../../shared/scheduling-types';
import { readCustomer, saveAppointment } from './appointments';
import { StaleError } from './schedule';
import { bookingDates, changedLater, copyOf, savedDates, type Plan } from './series-plan';
import { readChoice, readRepeat, type Choice } from './series-request';
import { storeContext } from './store-context';
import { checkAppointment, draftVisit, object, text, type Others } from './visit-draft';
import { BookingError, fail, type PlacedClash } from './visit-errors';
import { addEvent, snapshot } from './visit-events';
import type { StoredLine } from './visit-plan';
import { getVisit, isLater, readLines, readRow, readSeries, type VisitRow } from './visit-read';
import { setAppointmentStatus } from './visit-status';

const DAY_MS = 86_400_000;
const isSent = (value: unknown) => value !== undefined && value !== null;

/** `moving` no longer hold their saved place, and `placed` are visits as they will be. */
const without = (moving: Set<string>, placed: Visit[] = []): Others =>
  (saved) => [...saved.filter((visit) => !moving.has(visit.id)), ...placed];

const clashesOf = (error: unknown) => (error instanceof BookingError ? error.body.clashes as PlacedClash[] | undefined : undefined);

function outcomeOf(clashes: PlacedClash[], nobodyFree: boolean): SeriesDate['outcome'] {
  if (nobodyFree || clashes.some((clash) => clash.severity !== 'warn')) return 'blocked';
  return clashes.length ? 'warn' : 'free';
}

/** What saving each plan would meet, with the others in their new places. Skipped dates are judged too, but stay as they are. */
function judge(plans: Plan[], choice: Choice, moving: Set<string>, first: Visit[] = []): SeriesDate[] {
  const placed = [...first];
  return plans.map(({ date, local_start, body, row }) => {
    const answer = { date, local_start, appointment_id: row?.id ?? null };
    let draft;
    try {
      draft = draftVisit(body, row, row ? row.customer_id : body.customer_id || null, without(moving, placed));
    } catch (error) {
      const clashes = clashesOf(error);
      if (clashes?.[0]?.type !== 'time_skipped') throw error;
      return { ...answer, outcome: 'blocked', clashes, nobody_free: false, staff_names: (body.lines ?? []).map(() => null) };
    }
    const { visit, lines, data, clashes, nobody } = draft;
    if (!choice.skip.has(date)) placed.push({ ...visit, lines });
    const names = new Map(data.staff.map((person) => [person.id, person.name]));
    return {
      ...answer,
      outcome: outcomeOf(clashes, nobody.length > 0),
      clashes,
      nobody_free: nobody.length > 0,
      staff_names: lines.map((line) => (line.staff_id && names.get(line.staff_id)) || null),
    };
  });
}

/** Saves every plan that is not skipped, or refuses them all. Call inside the transaction of the request. */
function savePlans(plans: Plan[], choice: Choice, moving: Set<string>, seriesId: string, userId: string): SeriesResult {
  const dates = judge(plans, choice, moving);
  const covered = ({ date, outcome }: SeriesDate) =>
    choice.skip.has(date) || outcome === 'free' || (outcome === 'warn' && choice.book_anyway.has(date));
  if (!dates.every(covered)) throw new BookingError({ code: 'series_clash', dates }, 'Some dates of the series are not free');

  const kept = plans.filter((plan) => !choice.skip.has(plan.date));
  const waiting = new Set(moving);
  for (const { date, body, row } of kept) {
    const request = { ...body, version: row?.version, book_anyway: choice.book_anyway.has(date) };
    saveAppointment(request, userId, row?.id, { id: seriesId, others: without(waiting) });
    if (row) waiting.delete(row.id);
  }
  return { id: seriesId, changed: kept.length, skipped: plans.length - kept.length };
}

function createSeries(repeat: RepeatRequest, userId: string): string {
  const id = randomUUID();
  getDatabase().prepare('INSERT INTO appointment_series (id, every_weeks, created_by, created_at) VALUES (?, ?, ?, ?)')
    .run(id, repeat.every_weeks, userId, now());
  return id;
}

function checkLimit(plans: Plan[]): Plan[] {
  const last = plans[plans.length - 1].date;
  if (Date.parse(last) - Date.parse(storeContext().today) > REPEAT_LIMITS.maxDays * DAY_MS) {
    fail('The last appointment can be at most 2 years ahead');
  }
  return plans;
}

const allSkipped = (plans: Plan[], choice: Choice) => plans.every((plan) => choice.skip.has(plan.date));

// ── A new booking ────────────────────────────────────────────────────────────

function planBooking(body: any) {
  if (isSent(body.group_with)) fail('A group booking cannot be repeated');
  if (body.customer_id && typeof body.customer_id !== 'string') fail('Customer not found');
  const repeat = readRepeat(body.repeat);
  return { repeat, choice: readChoice(repeat), plans: checkLimit(bookingDates(body, repeat)) };
}

/** `POST /appointments`. With `repeat`, the first visit is saved like any other and the copies follow. */
export function bookAppointment(input: unknown, userId: string) {
  const body = object(input);
  if (!isSent(body.repeat)) return { appointment: saveAppointment(body, userId) };
  return withTxn(() => {
    const { repeat, choice, plans } = planBooking(body);
    if (allSkipped(plans, choice)) return { appointment: saveAppointment(body, userId), series: null };
    const seriesId = createSeries(repeat, userId);
    const { id } = saveAppointment(body, userId, undefined, { id: seriesId });
    const series = savePlans(plans, choice, new Set(), seriesId, userId);
    return { appointment: getVisit(id), series };
  });
}

// ── A saved visit ────────────────────────────────────────────────────────────

function planRepeat(row: VisitRow, input: unknown) {
  if (row.status === 'cancelled' || row.status === 'no_show') fail('A cancelled appointment or a no-show cannot be repeated', 409);
  if (row.group_id) fail('A group booking cannot be repeated', 409);
  const repeat = readRepeat(input);
  const inSeries = row.series_id ? readSeries([row.series_id]).filter((visit) => visit.status !== 'cancelled') : [];
  if (Math.max(inSeries.length, 1) + repeat.count - 1 > REPEAT_LIMITS.maxCount) {
    fail(`A series can have at most ${REPEAT_LIMITS.maxCount} appointments`);
  }
  const last = inSeries[inSeries.length - 1]?.starts_at ?? row.starts_at;
  const body = copyOf(row, readLines([row.id]).get(row.id)!);
  return { repeat, choice: readChoice(repeat), plans: checkLimit(savedDates(body, last, repeat)) };
}

function startSeries(id: string, repeat: RepeatRequest, userId: string): string {
  const seriesId = createSeries(repeat, userId);
  const before = snapshot(id);
  getDatabase().prepare('UPDATE appointments SET series_id = ?, version = version + 1, updated_at = ? WHERE id = ?').run(seriesId, now(), id);
  addEvent(id, userId, 'changed', { data: { before, after: snapshot(id) } });
  return seriesId;
}

/** `POST /appointments/:id/repeat`. */
export function repeatAppointment(id: string, input: unknown, userId: string) {
  return withTxn(() => {
    const row = readRow(id);
    const { repeat, choice, plans } = planRepeat(row, input);
    if (allSkipped(plans, choice)) fail('Leave at least one date to book');
    const series = savePlans(plans, choice, new Set(), row.series_id ?? startSeries(id, repeat, userId), userId);
    return { appointment: getVisit(id), series };
  });
}

// ── This and later ones ──────────────────────────────────────────────────────

function laterRows(row: VisitRow): VisitRow[] {
  if (!row.series_id) return fail('This appointment is not part of a series', 409);
  return readSeries([row.series_id]).filter((visit) => isLater(visit, row.starts_at)).map((visit) => readRow(visit.id));
}

/** Which later visits move along, and `plansFrom` for how they change once the new lines of this one are known. */
function planFollowing(row: VisitRow, body: any) {
  const choice = readChoice(body.following);
  const later = laterRows(row);
  if (row.status === 'cancelled' || row.status === 'no_show') fail('Book this appointment again before changing it', 409);
  if (JSON.stringify(readCustomer(body, row)) !== JSON.stringify(readCustomer({}, row))) {
    fail('The client can only be changed for one appointment at a time');
  }
  const notesChanged = body.notes !== undefined && text(body.notes, 'Notes', 2000) !== row.notes;
  const saved = readLines([row.id, ...later.map((visit) => visit.id)]);
  const laterVisits = later.map((visit) => ({ row: visit, lines: saved.get(visit.id)! }));
  const plansFrom = (lines: StoredLine[]) =>
    changedLater({ row, body, before: saved.get(row.id)!, lines, notesChanged }, laterVisits);
  // The new dates say who is skipped. They do not depend on who is free, so any draft will do.
  const plans = plansFrom(draftVisit(body, row, row.customer_id).lines);
  const moving = new Set(plans.filter((plan) => !choice.skip.has(plan.date)).map((plan) => plan.row!.id));
  return { choice, moving, plansFrom };
}

/** `PUT /appointments/:id`. With `following`, the later visits of the series change too. */
export function changeAppointment(id: string, input: unknown, userId: string) {
  const body = object(input);
  if (!isSent(body.following)) return { appointment: saveAppointment(body, userId, id) };
  return withTxn(() => {
    const row = readRow(id);
    if (body.version !== row.version) throw new StaleError(getVisit(id));
    const { choice, moving, plansFrom } = planFollowing(row, body);
    saveAppointment(body, userId, id, { others: without(moving) });
    const series = savePlans(plansFrom(readLines([id]).get(id)!), choice, moving, row.series_id!, userId);
    return { appointment: getVisit(id), series };
  });
}

/** `POST /appointments/:id/series/cancel`. */
export function cancelSeries(id: string, input: unknown, userId: string) {
  const { version, reason, note } = object(input);
  return withTxn(() => {
    const row = readRow(id);
    if (version !== row.version) throw new StaleError(getVisit(id));
    const later = laterRows(row);
    for (const visit of [row, ...later]) {
      setAppointmentStatus(visit.id, { status: 'cancelled', version: visit.version, reason, note }, userId);
    }
    const series: SeriesResult = { id: row.series_id!, changed: later.length, skipped: 0 };
    return { appointment: getVisit(id), series };
  });
}

// ── Checks ───────────────────────────────────────────────────────────────────

/** `POST /appointments/series/check`, for the three forms of `SeriesCheckRequest`. Only reads. */
export function checkSeries(input: unknown): SeriesCheckAnswer {
  const { id, booking, repeat, following } = object(input);
  if (!isSent(id)) {
    const { choice, plans } = planBooking({ ...object(booking), repeat });
    return { dates: judge(plans, choice, new Set()) };
  }
  const row = readRow(String(id));
  if (!isSent(following)) {
    const { choice, plans } = planRepeat(row, repeat);
    return { dates: judge(plans, choice, new Set()) };
  }
  const body = { ...object(booking), following };
  const { choice, moving, plansFrom } = planFollowing(row, body);
  const { visit, lines } = draftVisit(body, row, row.customer_id, without(moving));
  return { dates: judge(plansFrom(lines), choice, new Set([...moving, row.id]), [{ ...visit, lines }]) };
}

/** `POST /appointments/check`. With `following`, the visits that move along are not in the way. */
export function checkChange(input: unknown) {
  const body = object(input);
  if (!isSent(body.id) || !isSent(body.following)) return checkAppointment(body);
  return checkAppointment(body, without(planFollowing(readRow(String(body.id)), body).moving));
}
