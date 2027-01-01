/**
 * The dates of a series and the request body of each visit. Everything moves by whole days of wall time, so
 * that a visit keeps its time of day when the clocks change.
 */
import type { RepeatRequest } from '../../shared/daily-types';
import { storeContext } from './store-context';
import { localTime, readWall, type LineInput, type StoredLine } from './visit-plan';
import type { VisitRow } from './visit-read';

const DAY_MS = 86_400_000;

/** One visit to make, or with `row` one to change. `date` is its business day. */
export interface Plan {
  date: string;
  local_start: string;
  body: any;
  row?: VisitRow;
}

const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
const shiftWall = (wall: string, days: number) => addDays(wall.slice(0, 10), days) + wall.slice(10);

/** The business day of a wall time, also of one that the clocks skip. Before the day starts is after midnight. */
function wallDate(wall: string): string {
  const day = wall.slice(0, 10);
  return wall.slice(11) < storeContext().businessDayStart ? addDays(day, -1) : day;
}

/** When a request would begin. Later lines without a time of their own follow the first. */
function startWall(body: any): string {
  const { timezone } = storeContext();
  const lines: LineInput[] = Array.isArray(body.lines) ? body.lines : [];
  const own = lines.flatMap((line, index) => (line?.starts_at === undefined ? [] : [{ wall: line.starts_at, index }]));
  const asked = own[0]?.index === 0 ? own : [{ wall: body.starts_at, index: 0 }, ...own];
  for (const { wall, index } of asked) readWall(wall, undefined, timezone, index);
  return (asked.map(({ wall }) => wall) as string[]).sort()[0];
}

function shiftBody(body: any, days: number) {
  const shift = (at: unknown) => (typeof at === 'string' ? shiftWall(at, days) : at);
  const lines = Array.isArray(body.lines)
    ? body.lines.map((line: any) => (line?.starts_at === undefined ? line : { ...line, starts_at: shift(line.starts_at) }))
    : body.lines;
  return { ...body, starts_at: shift(body.starts_at), lines };
}

/** The copies of a request, counted from the week `firstWeeks` after it. */
function copies(body: any, firstWeeks: number, { every_weeks, count }: RepeatRequest): Plan[] {
  const start = startWall(body);
  return Array.from({ length: count - 1 }, (_, index) => {
    const days = 7 * (firstWeeks + every_weeks * (index + 1));
    const local_start = shiftWall(start, days);
    return { date: wallDate(local_start), local_start, body: shiftBody(body, days) };
  });
}

/** The copies of a new booking: who, what and the notes, but not its group, waitlist entry or override. */
export function bookingDates(body: any, repeat: RepeatRequest): Plan[] {
  const { customer_id, customer_name, customer_phone, notes, starts_at, lines } = body;
  return copies({ customer_id, customer_name, customer_phone, notes, starts_at, lines }, 0, repeat);
}

/** A saved visit as a new request, at today's prices. A person the client did not ask for is picked anew. */
export function copyOf(row: VisitRow, lines: StoredLine[]) {
  const { timezone } = storeContext();
  return {
    customer_id: row.customer_id,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    starts_at: localTime(row.starts_at, timezone),
    lines: lines.map((line) => ({
      service_id: line.service_id,
      staff_id: line.requested && line.staff_id ? line.staff_id : 'any',
      // A walk-in that is still waiting has no times.
      ...(line.starts_at ? { starts_at: localTime(line.starts_at, timezone) } : { after_previous: true }),
      duration: line.duration,
      processing: line.processing,
      finishing: line.finishing,
      cleanup: line.cleanup,
    })),
  };
}

/**
 * Copies after the series' last visit. That one may have been moved to another weekday: its week counts.
 * Steps that have passed are left out, so that repeating an old visit books nothing in the past.
 */
export function savedDates(body: ReturnType<typeof copyOf>, last: string, repeat: RepeatRequest): Plan[] {
  const lastDate = wallDate(localTime(last, storeContext().timezone));
  const start = startWall(body);
  const now = localTime(new Date().toISOString(), storeContext().timezone);
  let weeks = Math.round(daysBetween(wallDate(start), lastDate) / 7);
  while (shiftWall(start, 7 * (weeks + repeat.every_weeks)) <= now) weeks += repeat.every_weeks;
  return copies(body, weeks, repeat);
}

interface Change {
  row: VisitRow;
  body: any;
  /** The lines of the changed visit before and after. */
  before: StoredLine[];
  lines: StoredLine[];
  notesChanged: boolean;
}

/** A line of the request as it is for a later visit. `own` is what it became on the changed one. */
function laterLine(
  input: any, index: number, own: StoredLine, before: StoredLine[], saved: StoredLine | undefined, wall: (at: string) => string,
) {
  const kept = before.some((line) => line.id === own.id);
  const same = saved?.service_id === own.service_id;
  const follows = !own.starts_at
    || (index > 0 && input.starts_at === undefined && (input.same_time || input.after_previous || !kept));
  // Someone who was picked for "any" and not changed here says nothing about the other dates.
  const asked = input.staff_id === 'any' || own.requested ? input.staff_id ?? undefined : undefined;
  const person = own.requested && own.staff_id ? own.staff_id : 'any';
  // Where the later visit has another service, it takes all of this visit's line.
  const { duration, processing, finishing, cleanup } = !same && kept ? own : input;
  return {
    ...(same ? { id: saved!.id } : { service_id: own.service_id }),
    staff_id: asked ?? (same ? undefined : person),
    ...(follows ? { after_previous: true, same_time: input.same_time } : { starts_at: wall(own.starts_at!) }),
    duration,
    processing,
    finishing,
    cleanup,
    resource_id: input.resource_id,
  };
}

/** The later visits after a change of one: moved by as many days, to its time, and with its lines if they were sent. */
export function changedLater(change: Change, later: { row: VisitRow; lines: StoredLine[] }[]): Plan[] {
  const { row, body, before, lines, notesChanged } = change;
  const { timezone } = storeContext();
  const inputs: any[] | undefined = body.lines ?? undefined;
  const timed = lines.flatMap((line) => line.starts_at ?? []).sort();
  const start = localTime(timed[0] ?? row.starts_at, timezone);
  const moved = daysBetween(wallDate(localTime(row.starts_at, timezone)), wallDate(start));
  const sameTimes = body.starts_at === undefined && !inputs;

  return later.map((visit) => {
    const old = localTime(visit.row.starts_at, timezone);
    const days = daysBetween(wallDate(start), addDays(wallDate(old), moved));
    const wall = (at: string) => shiftWall(localTime(at, timezone), days);
    const local_start = sameTimes ? old : shiftWall(start, days);
    return {
      date: wallDate(local_start),
      local_start,
      row: visit.row,
      body: {
        ...(sameTimes ? {} : { starts_at: local_start }),
        ...(inputs ? { lines: inputs.map((input, index) => laterLine(input, index, lines[index], before, visit.lines[index], wall)) } : {}),
        ...(notesChanged ? { notes: body.notes } : {}),
      },
    };
  });
}
