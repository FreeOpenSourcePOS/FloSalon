/** "Every so many weeks, so many appointments", as typed. */
import { useState } from 'react';
import { addDays, dayOfLocal, localOf } from '@shared/calendar';
import { REPEAT_LIMITS, type RepeatRequest } from '@shared/daily-types';
import type { Schedule } from '../model';

const within = (text: string, min: number, max: number) =>
  Number.isInteger(Number(text)) && Number(text) >= min && Number(text) <= max;

/** With `existing`, the size of a series, the number typed is of appointments to add to it, not of all of them. */
export function usePattern(schedule: Schedule, existing = 0) {
  const added = existing > 0;
  const [weeks, setWeeks] = useState('1');
  const [today] = useState(() => dayOfLocal(localOf(Date.now(), schedule.timezone), schedule.business_day_start).date);
  const extra = added ? 1 : 0;
  const limits = { min: REPEAT_LIMITS.minCount - extra, max: REPEAT_LIMITS.maxCount - existing };
  const [count, setCount] = useState(added ? String(Math.min(3, limits.max)) : '4');
  const rule: RepeatRequest | null = within(weeks, 1, REPEAT_LIMITS.maxWeeks) && within(count, limits.min, limits.max)
    ? { every_weeks: Number(weeks), count: Number(count) + extra }
    : null;

  /** The date of the last appointment counted from the first, and whether that is too far ahead. */
  function reach(first: string) {
    const last = rule && /^\d{4}-\d{2}-\d{2}$/.test(first)
      ? addDays(first, 7 * rule.every_weeks * (rule.count - 1))
      : undefined;
    const beyond = !!last && (Date.parse(last) - Date.parse(today)) / 86_400_000 > REPEAT_LIMITS.maxDays;
    return { last, beyond };
  }

  return { added, weeks, setWeeks, count, setCount, limits, rule, reach };
}

export type Pattern = ReturnType<typeof usePattern>;
