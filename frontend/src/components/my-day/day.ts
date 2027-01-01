/** What a person's day shows, in order, and the one thing to do next with a visit. Nothing drawn. */
import { gaps } from '@shared/calendar';
import { openingWindow, shiftFor } from '@shared/scheduling';
import type { BlockKind } from '@shared/scheduling-types';
import type { VisitLine } from '@/lib/types';
import type { MyDay, MyVisit } from './useMyDay';

/** A shorter gap is not worth a row. */
const MIN_FREE_MS = 5 * 60_000;

export type Row =
  | { kind: 'visit'; start: number; visit: MyVisit }
  | { kind: BlockKind | 'free'; start: number; end: number };

/** Visits in order of time, with breaks, leave and the free time between visits. */
export function dayRows({ date, visits, schedule }: MyDay, staffId: string): Row[] {
  const data = { ...schedule, services: [], visits: [] };
  const opening = openingWindow(date, data)[0];
  const busy = visits
    .filter((visit) => visit.visit_status !== 'cancelled' && visit.visit_status !== 'no_show')
    .map((visit) => ({ visit, start: Date.parse(visit.starts_at), end: Date.parse(visit.ends_at) }));

  const blocks = schedule.blocks
    .filter((block) => block.staff_id === staffId || (!block.staff_id && !block.resource_id))
    .map((block) => {
      const start = Date.parse(block.starts_at);
      const end = Date.parse(block.ends_at);
      // Leave over several days shows as this day's opening hours.
      return {
        kind: block.kind,
        start: opening ? Math.max(start, opening.start) : start,
        end: opening ? Math.min(end, opening.end) : end,
      };
    });
  const pauses = shiftFor(date, staffId, data).breaks.map((pause) => ({ kind: 'break' as const, ...pause }));
  const away = [...blocks, ...pauses].filter((span) => span.end > span.start);

  const free = busy.length
    ? gaps(
      { start: Math.min(...busy.map((span) => span.start)), end: Math.max(...busy.map((span) => span.end)) },
      [...busy, ...away],
    ).filter((span) => span.end - span.start >= MIN_FREE_MS)
    : [];

  return [
    ...busy.map(({ visit, start }) => ({ kind: 'visit' as const, start, visit })),
    ...away,
    ...free.map((span) => ({ kind: 'free' as const, ...span })),
  ].sort((a, b) => a.start - b.start);
}

export type Step = { kind: 'arrived' } | { kind: 'start' | 'done'; line: VisitLine };

/**
 * The main button of a visit. A day to come has none; a day gone by only closes what was left running.
 * The visit holds this person's own lines only.
 */
export function nextStep(visit: MyVisit, date: string, today: string): Step | null {
  const status = visit.visit_status;
  if (date > today || status === 'cancelled' || status === 'no_show') return null;
  const running = visit.lines.find((line) => line.status === 'in_progress');
  if (running) return { kind: 'done', line: running };
  if (date < today) return null;
  if (status === 'booked' || status === 'confirmed') return { kind: 'arrived' };
  const waiting = visit.lines.find((line) => line.status === 'pending');
  return waiting && (status === 'arrived' || status === 'in_service') ? { kind: 'start', line: waiting } : null;
}
