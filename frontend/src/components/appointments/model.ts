/** Turns visits and working time into the columns of a grid. No state and nothing drawn. */
import {
  axisRange, dayScale, gaps, instantOf, layoutLanes, wallScale, type Scale, type Span,
} from '@shared/calendar';
import { lineBlocks, openingWindow, shiftFor } from '@shared/scheduling';
import type { ScheduleData, TimeBlock } from '@shared/scheduling-types';
import type { Product, StaffMember, Visit, VisitLine } from '@/lib/types';
import { isGone, STATUS_COLOURS } from './status';

export type ColourBy = 'status' | 'staff' | 'category';

export interface Schedule extends Omit<ScheduleData, 'services' | 'visits' | 'blocks' | 'staff'> {
  staff: ScheduleData['staff'];
  blocks: (TimeBlock & { reason: string | null })[];
}

export interface Choices {
  staff: StaffMember[];
  products: Product[];
  colours: Map<string, string>;
}

/** One line of a visit as a block. All numbers are minutes on its column's axis. */
export interface Item {
  id: string;
  visit: Visit;
  line: VisitLine;
  start: number;
  /** Client time ends. */
  end: number;
  /** Clean-up ends; the same as `end` without any. */
  cleanupEnd: number;
  /** Minutes from `start` to `start` while the staff member is free. */
  free: Span | null;
  lane: number;
  lanes: number;
  colour: string;
  movable: boolean;
}

export interface Shade extends Span {
  kind: TimeBlock['kind'];
  reason: string | null;
}

export interface Column {
  key: string;
  title: string;
  date: string;
  /** Null in the column of lines that need a person. */
  staffId: string | null;
  resourceId: string | null;
  /** The column of a person, headed by their initials and own colour. */
  person?: boolean;
  dot?: string | null;
  scale: Scale;
  items: Item[];
  off: Span[];
  shades: Shade[];
}

export interface Grid {
  columns: Column[];
  range: Span;
}

export interface BuildInput {
  visits: Visit[];
  schedule: Schedule;
  choices: Choices;
  colourBy: ColourBy;
  canManage: boolean;
}

interface Placing {
  key: string;
  title: string;
  date: string;
  staffId?: string | null;
  resourceId?: string | null;
  person?: boolean;
  dot?: string | null;
  scale: Scale;
  wants: (visit: Visit, line: VisitLine) => boolean;
}

function colourOf(input: BuildInput, visit: Visit, line: VisitLine): string {
  const { colourBy, choices } = input;
  let own: string | null | undefined;
  if (colourBy === 'status') return STATUS_COLOURS[visit.visit_status];
  if (colourBy === 'staff') own = choices.staff.find((person) => person.id === line.staff_id)?.colour;
  else own = choices.colours.get(choices.products.find((product) => product.id === line.service_id)?.category_id ?? '');
  return own || 'var(--accent-solid)';
}

function itemOf(input: BuildInput, visit: Visit, line: VisitLine, scale: Scale, now: Date): Omit<Item, 'lane' | 'lanes'> {
  const blocks = lineBlocks(line, now);
  const start = scale.toMin(blocks.client[0]?.start ?? Date.parse(line.started_at ?? line.starts_at!));
  // A line marked done the moment it started still needs something to click.
  const end = Math.max(start + 15, blocks.client[0] ? scale.toMin(blocks.client[0].end) : start);
  const freeFrom = start + line.duration;
  return {
    id: line.id,
    visit,
    line,
    start,
    end,
    cleanupEnd: Math.max(end, blocks.cleanup[0] ? scale.toMin(blocks.cleanup[0].end) : end),
    free: line.processing && freeFrom < end
      ? { start: line.duration, end: Math.min(end - start, line.duration + line.processing) } : null,
    colour: colourOf(input, visit, line),
    movable: input.canManage && !isGone(visit.visit_status) && !visit.order_id && line.status === 'pending',
  };
}

const openingSpans = (date: string, schedule: Schedule, scale: Scale): Span[] =>
  openingWindow(date, { ...schedule, services: [], visits: [] })
    .map((part) => ({ start: scale.toMin(part.start), end: scale.toMin(part.end) }));

/** What the rules call working time: opening hours, narrowed to the person's shift. */
function working(date: string, staffId: string | null, schedule: Schedule, scale: Scale): { open: Span[]; breaks: Span[] } {
  const opening = openingSpans(date, schedule, scale);
  if (!staffId) return { open: opening, breaks: [] };
  const own = shiftFor(date, staffId, { ...schedule, services: [], visits: [] });
  const toSpan = (part: Span) => ({ start: scale.toMin(part.start), end: scale.toMin(part.end) });
  const shift = own.shift.map(toSpan);
  const open = opening.flatMap((a) => shift.map((b) => ({ start: Math.max(a.start, b.start), end: Math.min(a.end, b.end) })))
    .filter((part) => part.end > part.start);
  return { open, breaks: own.breaks.map(toSpan) };
}

/** The hours a column shows without any booking. */
function usualHours(date: string, schedule: Schedule, scale: Scale): Span[] {
  const open = openingSpans(date, schedule, scale);
  if (open.length) return open;
  const at = (time: string) => scale.toMin(instantOf(`${date}T${time}`, schedule.timezone) ?? Date.parse(`${date}T${time}:00Z`));
  return [{ start: at('09:00'), end: at('21:00') }];
}

function buildGrid(input: BuildInput, places: Placing[]): Grid {
  const { schedule, visits } = input;
  const now = new Date();
  const drawn = places.map((place) => {
    const items = visits
      .filter((visit) => visit.business_date === place.date && !isGone(visit.visit_status))
      .flatMap((visit) => visit.lines
        .filter((line) => line.starts_at && place.wants(visit, line))
        .map((line) => itemOf(input, visit, line, place.scale, now)));
    return { place, items };
  });
  const range = axisRange(
    drawn.flatMap(({ place, items }) => [
      ...usualHours(place.date, schedule, place.scale),
      ...items.map((item) => ({ start: item.start, end: item.cleanupEnd })),
    ]),
    { start: 9 * 60, end: 21 * 60 },
  );

  const columns = drawn.map(({ place, items }): Column => {
    const staffId = place.staffId ?? null;
    const resourceId = place.resourceId ?? null;
    const lanes = layoutLanes(items.map((item) => ({ id: item.id, start: item.start, end: item.cleanupEnd })));
    const { open, breaks } = working(place.date, staffId, schedule, place.scale);
    const shades: Shade[] = breaks.map((part) => ({ ...part, kind: 'break', reason: null }));
    for (const block of schedule.blocks) {
      const mine = (!block.staff_id && !block.resource_id)
        || (block.staff_id !== null && block.staff_id === staffId)
        || (block.resource_id !== null && block.resource_id === resourceId);
      if (!mine) continue;
      const span = { start: place.scale.toMin(Date.parse(block.starts_at)), end: place.scale.toMin(Date.parse(block.ends_at)) };
      if (span.end > range.start && span.start < range.end) shades.push({ ...span, kind: block.kind, reason: block.reason });
    }
    return {
      key: place.key,
      title: place.title,
      date: place.date,
      staffId,
      resourceId,
      person: place.person,
      dot: place.dot,
      scale: place.scale,
      items: items.map((item) => ({ ...item, ...lanes.get(item.id)! })).sort((a, b) => a.start - b.start),
      off: gaps(range, open),
      shades,
    };
  });
  return { columns, range };
}

const scaleFor = (date: string, schedule: Schedule) => dayScale(date, schedule.timezone, schedule.business_day_start);

/**
 * A column for each person on shift or with work that day, and one for lines that need a person.
 * With `onlyStaff`, for someone who reads their own work, that person's column alone.
 */
export function dayGrid(input: BuildInput, date: string, needsPerson: string, onlyStaff?: { id: string; name: string }): Grid {
  const { schedule, visits, choices } = input;
  const scale = scaleFor(date, schedule);
  const lines = visits.filter((visit) => visit.business_date === date && !isGone(visit.visit_status))
    .flatMap((visit) => visit.lines.filter((line) => line.starts_at));
  const data = { ...schedule, services: [], visits: [] };
  const serves = schedule.staff.filter((person) => person.does_services && !person.left_on);
  let people = schedule.staff.filter((person) => lines.some((line) => line.staff_id === person.id)
    || (serves.includes(person) && shiftFor(date, person.id, data).shift.length > 0));
  // On a closed day the desk still needs somewhere to click.
  if (!people.length) people = serves;
  const shown = onlyStaff ? [onlyStaff] : people;
  const places: Placing[] = shown.map((person) => ({
    key: person.id,
    title: person.name,
    date,
    staffId: person.id,
    person: true,
    dot: choices.staff.find((one) => one.id === person.id)?.colour,
    scale,
    wants: (_visit, line) => line.staff_id === person.id,
  }));
  if (!onlyStaff && lines.some((line) => !line.staff_id)) {
    places.push({ key: 'none', title: needsPerson, date, scale, wants: (_visit, line) => !line.staff_id });
  }
  return buildGrid(input, places);
}

/** Seven days of one person. */
export function weekGrid(input: BuildInput, dates: string[], staffId: string, title: (date: string) => string): Grid {
  return buildGrid(input, dates.map((date) => ({
    key: date,
    title: title(date),
    date,
    staffId,
    scale: wallScale(date, input.schedule.timezone),
    wants: (_visit, line) => line.staff_id === staffId,
  })));
}

/** A column for each room, chair or machine in use or ready for use. */
export function roomGrid(input: BuildInput, date: string): Grid {
  const scale = scaleFor(date, input.schedule);
  const used = new Set(input.visits.filter((visit) => visit.business_date === date)
    .flatMap((visit) => visit.lines.flatMap((line) => line.resource_id ?? [])));
  return buildGrid(input, input.schedule.resources
    .filter((resource) => resource.is_active || used.has(resource.id))
    .map((resource) => ({
      key: resource.id,
      title: resource.name,
      date,
      resourceId: resource.id,
      scale,
      wants: (_visit, line) => line.resource_id === resource.id,
    })));
}
