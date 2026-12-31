/** What the booking form holds, and the request it stands for. */
import { dayOfLocal, instantOf, localOf, localOnDay } from '@shared/calendar';
import type { Visit } from '@/lib/types';

export const TIMINGS = ['duration', 'processing', 'finishing', 'cleanup'] as const;
export type Timing = (typeof TIMINGS)[number];

/**
 * When a line starts: after the ones before, with the one before, a set number of minutes after the visit's
 * start, or as saved (a walk-in not begun, or a service already started).
 */
export type Start = 'after' | 'same' | 'at' | 'keep';

export interface FormLine {
  key: string;
  id?: string;
  service_id: string;
  name: string;
  /** A person's id, `any`, or empty for a saved line without one. */
  staff: string;
  start: Start;
  offset: number;
  /** Empty means the service's own, or the saved, timing. */
  timing: Record<Timing, string>;
  /** Empty means automatic, or the saved one. */
  resource: string;
  saved?: { resource_id: string | null; price?: number; started: boolean } & Record<Timing, number>;
}

export interface FormState {
  client: { id: string | null; name: string; phone: string; notes: string | null };
  date: string;
  time: string;
  notes: string;
  lines: FormLine[];
}

const MINUTE = 60_000;
const noTiming = () => ({ duration: '', processing: '', finishing: '', cleanup: '' });
let keys = 0;

export const newLine = (service_id: string, name: string, staff: string): FormLine =>
  ({ key: `new-${++keys}`, service_id, name, staff, start: 'after', offset: 0, timing: noTiming(), resource: '' });

export const emptyState = (date: string, time: string): FormState =>
  ({ client: { id: null, name: '', phone: '', notes: null }, date, time, notes: '', lines: [] });

/** The form for a saved visit. With `copy`, for booking the same again. */
export function stateOf(visit: Visit, dayStart: string, copy?: { date: string; time: string }): FormState {
  const { date, time } = dayOfLocal(visit.local_start, dayStart);
  const visitStart = Date.parse(visit.starts_at);
  let previous: number | null = null;
  let ends = visitStart;
  const lines = visit.lines.map((line): FormLine => {
    const start = line.starts_at ? Date.parse(line.starts_at) : null;
    let mode: Start = 'at';
    if (start === null) mode = 'keep';
    else if (start === previous) mode = 'same';
    else if (start === ends) mode = 'after';
    if (start !== null) {
      previous = start;
      ends = Math.max(ends, Date.parse(line.ends_at!));
    }
    const saved = {
      resource_id: line.resource_id, price: line.price, started: line.status !== 'pending',
      duration: line.duration, processing: line.processing, finishing: line.finishing, cleanup: line.cleanup,
    };
    return {
      key: line.id,
      id: line.id,
      service_id: line.service_id,
      name: line.name,
      staff: line.staff_id && !line.requested && copy ? 'any' : line.staff_id ?? '',
      start: mode,
      offset: start === null ? 0 : Math.round((start - visitStart) / MINUTE),
      timing: noTiming(),
      resource: '',
      saved,
    };
  });
  const client = {
    id: visit.customer_id ?? null, name: visit.customer_name, phone: visit.customer_phone ?? '', notes: visit.customer_notes,
  };
  if (!copy) return { client, date, time, notes: visit.notes ?? '', lines };
  return {
    client,
    ...copy,
    notes: '',
    lines: lines.map((line) => ({
      ...line, id: undefined, saved: undefined, key: `copy-${++keys}`,
      start: line.start === 'keep' ? 'after' : line.start, staff: line.staff || 'any',
    })),
  };
}

export const isReady = (state: FormState) => /^\d{4}-\d{2}-\d{2}$/.test(state.date) && /^\d\d:\d\d$/.test(state.time);

/** The body of booking, changing and checking. `keep` leaves a saved walk-in's times alone. */
export function requestOf(state: FormState, dayStart: string, timezone: string) {
  const startsAt = localOnDay(state.date, state.time, dayStart);
  const instant = instantOf(startsAt, timezone);
  const timed = state.lines.some((line) => line.start !== 'keep');
  const lines = state.lines.map((line, index) => {
    // A started service stays as it is.
    if (line.saved?.started) return { id: line.id };
    const timing = Object.fromEntries(TIMINGS.filter((field) => line.timing[field] !== '')
      .map((field) => [field, Number(line.timing[field])]));
    let start: object = {};
    if (line.start === 'at') {
      start = { starts_at: instant === null || !line.offset ? startsAt : localOf(instant + line.offset * MINUTE, timezone) };
    } else if (line.start !== 'keep') {
      start = index === 0 ? { starts_at: startsAt } : line.start === 'same' ? { same_time: true } : { after_previous: true };
    }
    return {
      ...(line.id ? { id: line.id } : {}),
      service_id: line.service_id,
      ...(line.staff ? { staff_id: line.staff } : {}),
      ...start,
      ...timing,
      ...(line.resource ? { resource_id: line.resource } : {}),
    };
  });
  const { client } = state;
  return {
    ...(client.id ? { customer_id: client.id } : { customer_id: null, customer_name: client.name, customer_phone: client.phone }),
    notes: state.notes,
    ...(timed ? { starts_at: startsAt } : {}),
    lines,
  };
}

/**
 * "Save mine" after someone else changed the visit: what was typed stays, services they removed are
 * dropped and services they added are kept.
 */
export function keepMine(mine: FormState, before: Visit, theirs: Visit, dayStart: string): FormState {
  const fresh = stateOf(theirs, dayStart).lines;
  const known = new Set(before.lines.map((line) => line.id));
  const lines = mine.lines.flatMap((line) => {
    if (!line.id) return [line];
    const now = fresh.find((other) => other.id === line.id);
    return now ? [{ ...line, saved: now.saved }] : [];
  });
  return { ...mine, lines: [...lines, ...fresh.filter((line) => !known.has(line.id!))] };
}
