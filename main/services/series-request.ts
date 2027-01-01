/** The choices of a request for a series, checked. */
import { REPEAT_LIMITS, type RepeatRequest } from '../../shared/daily-types';
import { fail } from './visit-errors';

export interface Choice {
  skip: Set<string>;
  book_anyway: Set<string>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function readDates(value: unknown, name: string): Set<string> {
  if (value === undefined || value === null) return new Set();
  if (!Array.isArray(value) || value.some((date) => typeof date !== 'string')) return fail(`${name} must be a list of dates`);
  return new Set(value);
}

export function readChoice(value: unknown): Choice {
  if (!isObject(value)) return fail('following must be an object');
  return { skip: readDates(value.skip, 'skip'), book_anyway: readDates(value.book_anyway, 'book_anyway') };
}

export function readRepeat(value: unknown): RepeatRequest {
  if (!isObject(value)) return fail('repeat must be an object');
  const { maxWeeks, minCount, maxCount } = REPEAT_LIMITS;
  const within = (number: unknown, min: number, max: number) =>
    Number.isInteger(number) && (number as number) >= min && (number as number) <= max;
  if (!within(value.every_weeks, 1, maxWeeks)) fail(`Repeat every 1 to ${maxWeeks} weeks`);
  if (!within(value.count, minCount, maxCount)) fail(`A series must have from ${minCount} to ${maxCount} appointments`);
  return value as unknown as RepeatRequest;
}
