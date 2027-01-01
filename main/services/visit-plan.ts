/**
 * Lays out the lines of a visit as asked for: terms from the service or the person, start times,
 * who is free for "any", and a resource. Reads only; `shared/scheduling.ts` then judges the result.
 */
import { randomUUID } from 'node:crypto';
import { getDatabase } from '../db';
import { formatStoreLocalDateTime, instantForLocalTime } from '../../shared/business-date';
import { anyAvailable, freeResource } from '../../shared/scheduling';
import type { ScheduleData, Visit, VisitLine } from '../../shared/scheduling-types';
import { ownTerms } from './staff';
import { clashError, fail } from './visit-errors';

const MINUTE_MS = 60_000;
const MAX_MINUTES = 1440;
const MAX_SERVICES = 20;
const TIMINGS = ['duration', 'processing', 'finishing', 'cleanup'] as const;

export interface StoredLine extends VisitLine {
  name: string;
  price: number;
  /** The length the service was booked with; `duration` is the calendar time and can differ. */
  service_minutes: number;
  order_item_id: number | null;
}

/** One line of a request. Anything left out is kept (saved line) or comes from the service (new line). */
export interface LineInput {
  id?: unknown;
  service_id?: unknown;
  /** A person's id, `any`, or null to keep a saved line without one. */
  staff_id?: unknown;
  /** Store time, `YYYY-MM-DDTHH:MM`. */
  starts_at?: unknown;
  same_time?: unknown;
  after_previous?: unknown;
  duration?: unknown;
  processing?: unknown;
  finishing?: unknown;
  cleanup?: unknown;
  /** A resource id, or `any`. */
  resource_id?: unknown;
}

export const localTime = (startsAt: string, timezone: string) =>
  formatStoreLocalDateTime(new Date(startsAt), timezone).slice(0, 16).replace(' ', 'T');

export const clientEnd = (line: VisitLine) =>
  Date.parse(line.starts_at!) + (line.duration + line.processing + line.finishing) * MINUTE_MS;

/** A wall time as sent. One that is unchanged keeps its instant, which matters in the hour that repeats. */
export function readWall(value: unknown, saved: string | null | undefined, timezone: string, index = 0): string {
  if (saved && value === localTime(saved, timezone)) return saved;
  const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value) : null;
  const day = match ? Date.parse(match[1]) : NaN;
  if (!match || Number.isNaN(day) || new Date(day).toISOString().slice(0, 10) !== match[1]) {
    return fail('starts_at must be store time in the form YYYY-MM-DDTHH:MM');
  }
  const instant = instantForLocalTime(match[1], match[2], timezone);
  if (!instant) throw clashError([{ type: 'time_skipped', severity: 'never', line: '', with: null, index }]);
  return instant.toISOString();
}

export function readMinutes(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > MAX_MINUTES) {
    fail(`Duration must be a whole number of minutes from ${min} to ${MAX_MINUTES}`);
  }
  return value as number;
}

export function readService(id: unknown) {
  const product = typeof id === 'string'
    ? getDatabase().prepare("SELECT * FROM products WHERE id = ? AND kind = 'service' AND is_active = 1 AND deleted_at IS NULL").get(id) as any
    : undefined;
  return product ?? fail('Service not found');
}

export const minutesOf = (value: unknown) => Math.min(MAX_MINUTES, Math.max(0, Math.round(Number(value) || 0)));

/** Price and length of a service with a person: their own terms, else the service's. */
export function termsFor(staffId: string | null, product: any): { price: number; minutes: number } {
  const own = ownTerms(staffId, product.id);
  return {
    price: own.price ?? (Number(product.price) || 0),
    minutes: own.duration_minutes ?? minutesOf(product.service_duration_minutes),
  };
}

export interface PlanRequest {
  visit: Pick<Visit, 'id' | 'customer_id' | 'status' | 'source' | 'token' | 'arrived_at'>;
  inputs: LineInput[];
  saved: StoredLine[];
  /** Where the first line begins when it does not say. */
  startsAt: string | null;
  data: ScheduleData;
  now: Date;
}

export interface Plan {
  lines: StoredLine[];
  /** Places of the "any" lines that nobody is free for. */
  nobody: number[];
}

export function planLines({ visit, inputs, saved, startsAt, data, now }: PlanRequest): Plan {
  if (!Array.isArray(inputs) || !inputs.length) return fail('At least one service is required');
  if (inputs.length > MAX_SERVICES) return fail('Too many services');
  const db = getDatabase();
  const used = new Set<string>();
  const drafts = inputs.map((raw, index) => {
    const input: LineInput = raw && typeof raw === 'object' ? raw : fail('Each line must be an object');
    const found = input.id ? saved.find((line) => line.id === input.id) : undefined;
    if (input.id && (!found || used.has(found.id))) return fail('Line not found');
    if (found) used.add(found.id);
    // Another service on a line is a new line: the old one is removed.
    const old = found && (input.service_id === undefined || input.service_id === found.service_id) ? found : undefined;
    const product = old
      ? db.prepare('SELECT * FROM products WHERE id = ?').get(old.service_id) as any
      : readService(input.service_id);
    let staffId: string | null = old?.staff_id ?? null;
    const any = input.staff_id === 'any';
    if (any) staffId = null;
    else if (typeof input.staff_id === 'string' && input.staff_id) {
      if (input.staff_id !== old?.staff_id && !data.staff.some((person) => person.id === input.staff_id)) {
        return fail('Choose an active staff member');
      }
      staffId = input.staff_id;
    } else if (!old || (input.staff_id !== undefined && old.staff_id !== null)) return fail('Choose an active staff member');
    return { input, index, old, product, any, staffId, id: old?.id ?? randomUUID() };
  });
  const assigned = new Map<number, string | null>();

  const build = (): StoredLine[] => {
    let previous: number | null = null;
    let ends: number | null = null;
    return drafts.map(({ input, index, old, product, any, id, staffId }) => {
      const person = any ? assigned.get(index) ?? null : staffId;
      // A walk-in for anyone has no agreed price until someone takes it.
      const open = old && person && !old.staff_id && visit.source === 'walk_in' && old.order_item_id === null;
      const terms = old && !open ? null : termsFor(person, product);
      const timing = Object.fromEntries(TIMINGS.map((field) => {
        if (input[field] !== undefined) return [field, readMinutes(input[field])];
        if (old && !(terms && field === 'duration')) return [field, old[field]];
        return [field, field === 'duration' ? terms!.minutes : minutesOf(product[`${field}_minutes`])];
      })) as Pick<VisitLine, (typeof TIMINGS)[number]>;

      let start: string | null;
      if (input.starts_at !== undefined) start = readWall(input.starts_at, old?.starts_at, data.timezone, index);
      else if (input.same_time && previous !== null) start = new Date(previous).toISOString();
      else if (input.after_previous || !old) {
        const at = ends ?? (startsAt ? Date.parse(startsAt) : null);
        if (at === null) return fail('starts_at is required');
        start = new Date(at).toISOString();
      } else start = old.starts_at;

      const line: StoredLine = {
        ...timing,
        id,
        service_id: old?.service_id ?? product.id,
        name: old?.name ?? product.name,
        price: terms?.price ?? old!.price,
        service_minutes: terms?.minutes ?? old!.service_minutes,
        staff_id: person,
        requested: any ? false : old && old.staff_id === person ? old.requested : true,
        resource_id: old?.resource_id ?? null,
        starts_at: start,
        status: old?.status ?? (visit.status === 'done' ? 'done' : 'pending'),
        started_at: old?.started_at ?? null,
        done_at: old?.done_at ?? (visit.status === 'done' ? now.toISOString() : null),
        order_item_id: old?.order_item_id ?? null,
      };
      if (start) {
        previous = Date.parse(start);
        ends = Math.max(ends ?? 0, clientEnd(line));
      }
      return line;
    });
  };

  // People first: the named ones are all in place before anyone is picked for "any".
  let lines = build();
  const nobody: number[] = [];
  for (const { index, any } of drafts) {
    if (!any) continue;
    const person = anyAvailable({ ...visit, lines }, lines[index].id, data, now);
    if (person) assigned.set(index, person.id);
    else nobody.push(index);
    lines = build();
  }
  assignResources(visit, drafts, lines, data, now);
  return { lines, nobody };
}

type Draft = { input: LineInput; old?: StoredLine; product: any };

/**
 * A chosen resource is taken as it is. Otherwise a saved line keeps its own while that is free, and
 * others take the first free one of the service's group. With none free, one is still proposed, so that
 * the clash shows and can be overridden.
 */
function assignResources(visit: PlanRequest['visit'], drafts: Draft[], lines: StoredLine[], data: ScheduleData, now: Date): void {
  const open: { index: number; group: string }[] = [];
  drafts.forEach(({ input, old, product }, index) => {
    const line = lines[index];
    const group: string | null = product?.resource_group || null;
    const chosen = input.resource_id === 'any' || input.resource_id === null ? undefined : input.resource_id;
    if (chosen !== undefined) {
      const resource = data.resources.find((row) => row.id === chosen);
      if (!resource || (resource.id !== old?.resource_id && resource.group_name !== group)) {
        fail('Choose a room, chair or machine of this service');
      }
      line.resource_id = resource!.id;
      return;
    }
    const unchanged = old && input.resource_id === undefined && old.starts_at === line.starts_at
      && TIMINGS.every((field) => old[field] === line[field]);
    if (unchanged) return;
    line.resource_id = null;
    if (group && line.starts_at) open.push({ index, group });
  });
  for (const { index, group } of open) {
    const line = lines[index];
    const own = drafts[index].old?.resource_id;
    const full = { ...visit, lines };
    const kept = own && freeResource(full, line.id, group,
      { ...data, resources: data.resources.filter((row) => row.id === own) }, now);
    const members = data.resources.filter((row) => row.group_name === group);
    line.resource_id = kept || freeResource(full, line.id, group, data, now)
      || (members.find((row) => row.is_active) ?? members[0])?.id || null;
  }
}
