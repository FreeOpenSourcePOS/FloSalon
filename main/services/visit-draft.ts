/**
 * A visit as a request would leave it, judged by the scheduling rules before anything is written, and the
 * answer of `POST /appointments/check`. Reads only; saving calls this inside its transaction.
 */
import { randomUUID } from 'node:crypto';
import { businessDateForInstant } from '../../shared/business-date';
import { checkVisit, freePeople, moveVisit } from '../../shared/scheduling';
import type { Clash, ScheduleData, Visit, VisitStatus } from '../../shared/scheduling-types';
import { hasPermission } from './authorization';
import { scheduleData } from './schedule';
import { storeContext } from './store-context';
import { clashError, fail, type PlacedClash } from './visit-errors';
import { clientEnd, localTime, planLines, readWall, type LineInput, type Plan, type PlanRequest, type StoredLine } from './visit-plan';
import { clientRecords, readLines, readRow, type VisitRow } from './visit-read';

const STEP_MS = 15 * 60_000;
const SUGGESTIONS = 3;

export const object = (value: unknown): any => (value && typeof value === 'object' ? value : {});

export function text(value: unknown, name: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(`${name} must be text`);
  const trimmed = (value as string).trim();
  if (trimmed.length > max) fail(`${name} is too long`);
  return trimmed || null;
}

export const dateOf = (instant: string, data: Pick<ScheduleData, 'timezone' | 'business_day_start'>) =>
  businessDateForInstant({ instant: new Date(instant), timezone: data.timezone, startTime: data.business_day_start });

/** The schedule around every day these instants touch. */
export function dataAround(instants: (string | null)[]): ScheduleData {
  const ctx = storeContext();
  const settings = { timezone: ctx.timezone, business_day_start: ctx.businessDayStart };
  const dates = instants.filter((at): at is string => !!at).map((at) => dateOf(at, settings)).sort();
  return scheduleData(dates[0] ?? ctx.today, dates[dates.length - 1] ?? ctx.today);
}

export const placed = (clashes: Clash[], lines: { id: string }[]): PlacedClash[] =>
  clashes.map((clash) => ({ ...clash, index: lines.findIndex((line) => line.id === clash.line) }));

const SCHEDULE_FIELDS = [
  'service_id', 'staff_id', 'resource_id', 'starts_at', 'duration', 'processing', 'finishing', 'cleanup',
] as const;

/** The visits to judge against, made from the saved ones, when several change at once. */
export type Others = (saved: Visit[]) => Visit[];

/** Only lines that change are judged: what was accepted before does not have to be accepted again. */
export function draftVisit(body: any, row: VisitRow | undefined, customerId: string | null, others: Others = (saved) => saved) {
  const { timezone } = storeContext();
  const saved = row ? readLines([row.id]).get(row.id)! : [];
  const visit = {
    id: row?.id ?? randomUUID(),
    customer_id: customerId,
    status: row?.status ?? 'booked' as VisitStatus,
    source: row?.source ?? 'booked' as const,
    token: row?.token ?? null,
    arrived_at: row?.arrived_at ?? null,
  };
  const inputs: LineInput[] | null = body.lines ?? null;
  if (!inputs && !row) fail('At least one service is required');

  const startsAt = body.starts_at === undefined ? row?.starts_at ?? null : readWall(body.starts_at, row?.starts_at, timezone);
  const asked = [startsAt, ...saved.map((line) => line.starts_at)];
  if (Array.isArray(body.lines)) {
    body.lines.forEach((line: any, index: number) => {
      if (line?.starts_at !== undefined) asked.push(readWall(line.starts_at, undefined, timezone, index));
    });
  }
  const around = dataAround(asked);
  const data = { ...around, visits: others(around.visits) };
  const now = new Date();

  let lines = saved;
  let nobody: number[] = [];
  if (inputs) {
    ({ lines, nobody } = planLines({ visit, inputs, saved, startsAt, data, now }));
    const removed = saved.filter((line) => !lines.some((kept) => kept.id === line.id));
    if (removed.some((line) => line.started_at || line.order_item_id)) fail('A service that has started cannot be removed here', 409);
  } else if (body.starts_at !== undefined) {
    lines = moveVisit(saved, startsAt!) as StoredLine[];
  }

  const changed = new Set(lines.filter((line) => {
    const before = saved.find((other) => other.id === line.id);
    return !before || customerId !== row!.customer_id || SCHEDULE_FIELDS.some((field) => before[field] !== line[field]);
  }).map((line) => line.id));
  const checked = changed.size ? checkVisit({ ...visit, lines }, data, now) : { clashes: [], inPast: false };
  const clashes = placed(checked.clashes.filter((clash) => changed.has(clash.line)), lines);
  return { visit, saved, data, inputs, lines, nobody, clashes, inPast: checked.inPast, now };
}

/**
 * Warnings need `book_anyway` and overrides need `override {reason}` from someone allowed to; some clashes
 * can never be booked. Returns what to record when something was booked over.
 */
export function acceptClashes(body: any, clashes: PlacedClash[], userId: string) {
  if (!clashes.length) return null;
  const reason = text(object(body.override).reason, 'Reason', 200);
  if (body.override !== undefined && !reason) fail('A reason is required');
  const never = clashes.filter((clash) => clash.severity === 'never');
  if (never.length) throw clashError(never);
  const overrides = clashes.filter((clash) => clash.severity === 'override');
  if (overrides.length) {
    if (!reason) throw clashError(overrides);
    if (!hasPermission(userId, 'appointments.override')) fail('Only an owner or manager can book over this', 403);
  }
  const warnings = clashes.filter((clash) => clash.severity === 'warn');
  if (warnings.length && !reason && body.book_anyway !== true) throw clashError(warnings);
  return { type: overrides.length ? 'override' : 'book_anyway', reason, data: { clashes } };
}

/** The plan when nothing would clash and somebody is free for every line, else null. */
export function clearPlan(request: PlanRequest): Plan | null {
  const plan = planLines(request);
  const clear = !plan.nobody.length && !checkVisit({ ...request.visit, lines: plan.lines }, request.data, request.now).clashes.length;
  return clear ? plan : null;
}

/** The next quarter hours of the same day at which nothing would clash and somebody is free. */
function nextFree({ visit, saved, data, inputs, lines, now }: ReturnType<typeof draftVisit>): string[] {
  const starts = lines.flatMap((line) => (line.starts_at ? [Date.parse(line.starts_at)] : []));
  if (!starts.length) return [];
  const first = Math.min(...starts);
  const day = dateOf(new Date(first).toISOString(), data);
  const asked: LineInput[] = inputs ?? saved.map((line) => ({ id: line.id }));
  const found: string[] = [];
  for (let at = Math.ceil((Math.max(first, now.getTime()) + 1) / STEP_MS) * STEP_MS; found.length < SUGGESTIONS; at += STEP_MS) {
    const startsAt = new Date(at).toISOString();
    if (dateOf(startsAt, data) !== day) break;
    // The same request with every line later by the same time, so that people and rooms are picked again.
    const later = asked.map((input, index) => {
      const start = lines[index].starts_at;
      return start
        ? { ...input, starts_at: localTime(new Date(Date.parse(start) + at - first).toISOString(), data.timezone) }
        : input;
    });
    try {
      if (clearPlan({ visit, inputs: later, saved, startsAt, data, now })) found.push(localTime(startsAt, data.timezone));
    } catch {
      continue; // A time that the clocks skip.
    }
  }
  return found;
}

/** What saving would meet, without saving anything. `id` names the visit being changed. */
export function checkAppointment(input: unknown, others?: Others) {
  const body = object(input);
  const row = body.id === undefined ? undefined : readRow(String(body.id));
  const customerId = body.customer_id === undefined ? row?.customer_id ?? null : body.customer_id || null;
  if (customerId !== null && typeof customerId !== 'string') fail('Customer not found');
  const draft = draftVisit(body, row, customerId, others);
  const { visit, data, lines, nobody, clashes, now } = draft;
  return {
    clashes,
    in_past: draft.inPast,
    lines: lines.map((line, index) => ({
      id: draft.saved.some((old) => old.id === line.id) ? line.id : null,
      service_id: line.service_id,
      price: line.price,
      staff_id: line.staff_id,
      resource_id: line.resource_id,
      starts_at: line.starts_at,
      local_start: line.starts_at && localTime(line.starts_at, data.timezone),
      ends_at: line.starts_at && new Date(clientEnd(line)).toISOString(),
      duration: line.duration,
      processing: line.processing,
      finishing: line.finishing,
      cleanup: line.cleanup,
      nobody_free: nobody.includes(index),
      free_people: line.starts_at
        ? freePeople({ ...visit, lines }, line.id, data, now).map(({ id, name }) => ({ id, name }))
        : [],
    })),
    next_free: clashes.length || nobody.length ? nextFree(draft) : [],
    client_record: (customerId && clientRecords([customerId as string]).get(customerId as string)) || null,
  };
}
