/**
 * The arithmetic of the calendar screen: where a block sits, what overlaps, where a drag or a key lands.
 * A column counts minutes from its own zero. A day column counts real minutes from the start of the business
 * day, so a clock change makes it 23 or 25 hours long; a week column counts minutes on the wall clock, so that
 * the seven days share one time axis. Pure, and tested in tests/calendar.test.cjs.
 */
import { dayBoundsInTimezone, formatStoreLocalDateTime, instantForLocalTime } from './business-date';

export const SNAP = 15;
const MINUTE = 60_000;
const DAY = 1440;

export interface Span {
  start: number;
  end: number;
}

export interface Scale {
  /** Minutes on this column's axis. */
  toMin: (instant: number) => number;
  /** The store's wall time, `YYYY-MM-DDTHH:MM`, at a minute of the axis. */
  toLocal: (min: number) => string;
}

export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY * MINUTE).toISOString().slice(0, 10);

export const localOf = (instant: number, timezone: string): string =>
  formatStoreLocalDateTime(new Date(instant), timezone).slice(0, 16).replace(' ', 'T');

/** The instant of a wall time, or null for one that daylight saving skips. */
export function instantOf(local: string, timezone: string): number | null {
  const [date, time] = local.split('T');
  return instantForLocalTime(date, time, timezone)?.getTime() ?? null;
}

/** The instant a business day begins. */
export function dayOrigin(date: string, timezone: string, dayStart: string): number {
  return Date.parse(`${dayBoundsInTimezone(date, timezone, dayStart)[0].replace(' ', 'T')}Z`);
}

export function dayScale(date: string, timezone: string, dayStart: string): Scale {
  const origin = dayOrigin(date, timezone, dayStart);
  return {
    toMin: (instant) => (instant - origin) / MINUTE,
    toLocal: (min) => localOf(origin + min * MINUTE, timezone),
  };
}

const wallMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

export function wallScale(date: string, timezone: string): Scale {
  return {
    toMin: (instant) => {
      const [day, time] = localOf(instant, timezone).split('T');
      return ((Date.parse(day) - Date.parse(date)) / MINUTE) + wallMinutes(time);
    },
    toLocal: (min) => {
      const day = Math.floor(min / DAY);
      const rest = Math.round(min - day * DAY);
      return `${addDays(date, day)}T${String(Math.floor(rest / 60)).padStart(2, '0')}:${String(rest % 60).padStart(2, '0')}`;
    },
  };
}

/** A time before the business day starts is after midnight, on the next calendar date. */
export const localOnDay = (date: string, time: string, dayStart: string): string =>
  `${time < dayStart ? addDays(date, 1) : date}T${time}`;

/** The business date whose sheet shows this wall time. */
export function dayOfLocal(local: string, dayStart: string): { date: string; time: string; afterMidnight: boolean } {
  const [day, time] = local.split('T');
  const afterMidnight = time < dayStart;
  return { date: afterMidnight ? addDays(day, -1) : day, time, afterMidnight };
}

/** Monday to Sunday of the week holding `date`. */
export function weekDates(date: string): string[] {
  const monday = addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

export const snap = (min: number): number => Math.round(min / SNAP) * SNAP;

/** The hours to draw: the given ones stretched to fit every span, in whole hours. */
export function axisRange(spans: Span[], fallback: Span): Span {
  const all = spans.length ? spans : [fallback];
  return {
    start: Math.floor(Math.min(...all.map((span) => span.start)) / 60) * 60,
    end: Math.ceil(Math.max(...all.map((span) => span.end)) / 60) * 60,
  };
}

/** What of `range` no span covers. */
export function gaps(range: Span, spans: Span[]): Span[] {
  const found: Span[] = [];
  let at = range.start;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start > at) found.push({ start: at, end: Math.min(span.start, range.end) });
    at = Math.max(at, span.end);
    if (at >= range.end) break;
  }
  if (at < range.end) found.push({ start: at, end: range.end });
  return found.filter((span) => span.end > span.start);
}

export interface Lane {
  lane: number;
  lanes: number;
}

/** Puts blocks that share time side by side. Blocks that only touch do not share time. */
export function layoutLanes(items: (Span & { id: string })[]): Map<string, Lane> {
  const placed = new Map<string, Lane>();
  let group: Lane[] = [];
  let ends: number[] = [];
  for (const item of [...items].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (ends.every((end) => end <= item.start)) {
      group = [];
      ends = [];
    }
    const free = ends.findIndex((end) => end <= item.start);
    const lane = free === -1 ? ends.length : free;
    ends[lane] = item.end;
    const entry = { lane, lanes: 1 };
    group.push(entry);
    for (const other of group) other.lanes = ends.length;
    placed.set(item.id, entry);
  }
  return placed;
}

/** Where a dragged block begins: the pointer less the grab point, on a quarter hour, inside the axis. */
export function dragStart(pointer: number, grab: number, range: Span): number {
  return Math.min(Math.max(snap(pointer - grab), range.start), range.end - SNAP);
}

export const dragLength = (pointer: number, start: number): number => Math.max(SNAP, snap(pointer - start));

export interface Cursor {
  col: number;
  min: number;
  /** The block the cursor is on. */
  id?: string;
}

export type Arrow = 'up' | 'down' | 'left' | 'right';

type Columns = (Span & { id: string })[][];

const covering = (items: Columns[number], min: number) =>
  items.filter((item) => item.start < min + SNAP && item.end > min).sort((a, b) => a.start - b.start);

/** Arrows go between free quarter hours and blocks; left and right pass through blocks side by side first. */
export function cursorStep(cursor: Cursor, arrow: Arrow, columns: Columns, range: Span): Cursor {
  if (!columns.length) return cursor;
  const col = Math.min(cursor.col, columns.length - 1);
  const items = columns[col];
  const current = items.find((item) => item.id === cursor.id);
  const onto = (at: number, column: number, found = covering(columns[column], at)[0]): Cursor =>
    (found ? { col: column, min: found.start, id: found.id } : { col: column, min: at });
  const clamp = (at: number) => Math.min(Math.max(at, range.start), range.end - SNAP);

  if (arrow === 'left' || arrow === 'right') {
    const step = arrow === 'left' ? -1 : 1;
    if (current) {
      // Every block that shares time with this one, also one that starts later.
      const beside = items.filter((item) => item.start < current.end && item.end > current.start).sort((a, b) => a.start - b.start);
      const next = beside[beside.indexOf(current) + step];
      if (next) return { col, min: next.start, id: next.id };
    }
    const column = col + step;
    return column < 0 || column >= columns.length ? { ...cursor, col } : onto(clamp(cursor.min), column);
  }
  if (arrow === 'down') {
    const at = clamp(current ? Math.ceil(current.end / SNAP) * SNAP : cursor.min + SNAP);
    const next = covering(items, at).find((item) => !current || item.start > current.start);
    return current && at < current.end ? cursor : onto(at, col, next);
  }
  const at = clamp(current ? Math.floor((current.start - 1) / SNAP) * SNAP : cursor.min - SNAP);
  if (current && at >= current.start) return cursor;
  return onto(at, col, covering(items, at).reverse().find((item) => !current || item.start < current.start));
}

export interface Ghost {
  col: number;
  start: number;
  length: number;
}

/** A step of move mode. */
export function moveStep(ghost: Ghost, key: Arrow | 'longer' | 'shorter', columns: number, range: Span): Ghost {
  if (key === 'longer') return { ...ghost, length: ghost.length + SNAP };
  if (key === 'shorter') return { ...ghost, length: Math.max(SNAP, ghost.length - SNAP) };
  if (key === 'left') return { ...ghost, col: Math.max(0, ghost.col - 1) };
  if (key === 'right') return { ...ghost, col: Math.min(columns - 1, ghost.col + 1) };
  const start = ghost.start + (key === 'up' ? -SNAP : SNAP);
  return { ...ghost, start: Math.min(Math.max(start, range.start), range.end - SNAP) };
}

export type Command =
  | 'day' | 'week' | 'rooms' | 'list' | 'today' | 'previous' | 'next' | 'new' | 'walkIn' | 'search' | 'help';

const COMMANDS: Record<string, Command> = {
  d: 'day', w: 'week', r: 'rooms', l: 'list', t: 'today', '[': 'previous', ']': 'next',
  n: 'new', k: 'walkIn', '/': 'search', '?': 'help',
};

/** What a key pressed outside a field asks for. Shortcuts of the browser and system are left alone. */
export function commandFor(event: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): Command | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  return COMMANDS[event.key.toLowerCase()] ?? null;
}

export function gridKey(key: string, rightToLeft = false): Arrow | 'longer' | 'shorter' | 'open' | 'move' | 'cancel' | null {
  if (key === 'ArrowUp') return 'up';
  if (key === 'ArrowDown') return 'down';
  if (key === 'ArrowLeft') return rightToLeft ? 'right' : 'left';
  if (key === 'ArrowRight') return rightToLeft ? 'left' : 'right';
  if (key === '+' || key === '=') return 'longer';
  if (key === '-') return 'shorter';
  if (key === 'Enter') return 'open';
  if (key === 'Escape') return 'cancel';
  return key.toLowerCase() === 'm' ? 'move' : null;
}

// ── Changing a visit ─────────────────────────────────────────────────────────

export interface MovableLine {
  id: string;
  staff_id: string | null;
  resource_id: string | null;
  starts_at: string | null;
  duration: number;
  status: string;
}

export interface Change {
  /** Wall time the line, or with `wholeVisit` its visit, is to start. */
  local?: string;
  staffId?: string;
  resourceId?: string;
  duration?: number;
  wholeVisit?: boolean;
}

export interface VisitEdit {
  starts_at?: string;
  lines?: { id: string; starts_at?: string; staff_id?: string; resource_id?: string; duration?: number }[];
}

/**
 * The body of `PUT /appointments/:id` for a move or a new length. Every line is named, because one left out
 * is removed. Moving the whole visit shifts the lines not started and keeps the gaps between them; a new
 * person takes the lines of the person the block was dragged from. Null when nothing would change.
 */
export function visitEdit(lines: MovableLine[], lineId: string, change: Change, timezone: string): VisitEdit | null {
  const target = lines.find((line) => line.id === lineId);
  if (!target?.starts_at) return null;
  const from = Date.parse(target.starts_at);
  const to = change.local === undefined || change.local === localOf(from, timezone) ? from : instantOf(change.local, timezone);
  if (to === null) return null;
  const by = to - from;
  const staffChanged = change.staffId !== undefined && change.staffId !== target.staff_id;
  const roomChanged = change.resourceId !== undefined && change.resourceId !== target.resource_id;
  const lengthChanged = change.duration !== undefined && change.duration !== target.duration;
  if (!by && !staffChanged && !roomChanged && !lengthChanged) return null;

  return {
    lines: lines.map((line) => {
      const edit: NonNullable<VisitEdit['lines']>[number] = { id: line.id };
      const own = line.id === lineId;
      const moves = by !== 0 && line.status === 'pending' && line.starts_at && (own || change.wholeVisit);
      if (moves) edit.starts_at = localOf(Date.parse(line.starts_at!) + by, timezone);
      const sameHands = change.wholeVisit && line.status === 'pending' && line.staff_id === target.staff_id;
      if (staffChanged && (own || sameHands)) edit.staff_id = change.staffId;
      if (own && roomChanged) edit.resource_id = change.resourceId;
      if (own && lengthChanged) edit.duration = change.duration;
      return edit;
    }),
  };
}

/** The request that puts an edit back, or null when it cannot be: nobody can be taken off a line. */
export function undoEdit(before: MovableLine[], edit: VisitEdit, timezone: string): VisitEdit | null {
  const lines: NonNullable<VisitEdit['lines']> = [];
  for (const sent of edit.lines ?? []) {
    const old = before.find((line) => line.id === sent.id);
    if (!old) return null;
    if (sent.staff_id !== undefined && !old.staff_id) return null;
    lines.push({
      id: old.id,
      ...(old.starts_at ? { starts_at: localOf(Date.parse(old.starts_at), timezone) } : {}),
      ...(old.staff_id ? { staff_id: old.staff_id } : {}),
      ...(old.resource_id ? { resource_id: old.resource_id } : {}),
      duration: old.duration,
    });
  }
  return { lines };
}
