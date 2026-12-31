/** What can be wrong with working hours, checked the same way by the API and the settings screen. */
import type { ShiftBreak } from './scheduling-types';

export interface DayHours {
  starts: string;
  ends: string;
  breaks: ShiftBreak[];
}

export type DayProblem = 'same_times' | 'break_outside' | 'break_overlap';

const WALL_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isWallTime = (value: unknown): value is string => typeof value === 'string' && WALL_TIME.test(value);

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
/** Minutes from `start` to `time`, going forward round the clock. */
const after = (start: string, time: string) => (minutes(time) - minutes(start) + 1440) % 1440;

/** An end that is not after its start is on the next day. Breaks must lie inside and apart. */
export function dayProblem({ starts, ends, breaks }: DayHours): DayProblem | null {
  if (starts === ends) return 'same_times';
  const length = after(starts, ends);
  const spans = breaks.map((pause) => [after(starts, pause.starts), after(starts, pause.ends)]);
  if (spans.some(([from, to]) => to <= from || to > length)) return 'break_outside';
  spans.sort((a, b) => a[0] - b[0]);
  return spans.some((span, index) => index > 0 && span[0] < spans[index - 1][1]) ? 'break_overlap' : null;
}

/** Weekdays (0 is Sunday) whose overnight hours run past the start of the next day's. */
export function runsIntoNextDay(days: (DayHours & { weekday: number })[]): number[] {
  return days
    .filter((day) => {
      const next = days.find((other) => other.weekday === (day.weekday + 1) % 7);
      return !!next && day.ends <= day.starts && day.ends > next.starts;
    })
    .map((day) => day.weekday);
}
