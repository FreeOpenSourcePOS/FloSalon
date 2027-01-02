/** Periods in business days, counted from the business day the server says it is. */
import { addDays, weekDates } from '@shared/calendar';

export const PRESETS = ['today', 'yesterday', 'thisWeek', 'thisMonth', 'lastMonth'] as const;
export type Preset = (typeof PRESETS)[number];
export type Range = { from: string; to: string };

export function rangeOf(preset: Preset, today: string): Range {
  const monthStart = `${today.slice(0, 8)}01`;
  if (preset === 'today') return { from: today, to: today };
  if (preset === 'yesterday') return { from: addDays(today, -1), to: addDays(today, -1) };
  if (preset === 'thisWeek') return { from: weekDates(today)[0], to: today };
  if (preset === 'thisMonth') return { from: monthStart, to: today };
  const to = addDays(monthStart, -1);
  return { from: `${to.slice(0, 8)}01`, to };
}

/** A whole date that exists; a year still being typed is not one yet. */
export const isDate = (value: string | null): value is string =>
  !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '2000-01-01' && !Number.isNaN(Date.parse(value))
  // 30 February parses, as a day in March.
  && new Date(value).toISOString().slice(0, 10) === value;
