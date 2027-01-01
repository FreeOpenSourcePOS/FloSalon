/** The dates of a series as saving would meet them, and what was chosen for the ones that clash. */
import axios from 'axios';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { SeriesCheckAnswer, SeriesCheckRequest, SeriesClashAnswer, SeriesDate } from '@shared/daily-types';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';

const WAIT_MS = 500;

export type Choice = 'book' | 'skip';

/** A choice holds only while the date would meet the same thing. */
const situation = (date: SeriesDate) =>
  JSON.stringify([date.local_start, date.staff_names, date.clashes.map((clash) => [clash.type, clash.index, clash.with])]);

const datesOfClash = (error: unknown) => {
  const data = axios.isAxiosError(error) ? error.response?.data as Partial<SeriesClashAnswer> | undefined : undefined;
  return data?.code === 'series_clash' ? data.dates : undefined;
};

/** `request` is null while there is nothing to check yet. */
export function useSeries(request: SeriesCheckRequest | null) {
  const apiError = useApiError();
  const tc = useTranslations('common');
  const loadFailed = tc('loadFailed');
  const key = request ? JSON.stringify(request) : '';
  const [answer, setAnswer] = useState<{ key: string; dates: SeriesDate[] | null; error: string }>({ key: '', dates: null, error: '' });
  /** What a refused save answered, which is newer than the check. */
  const [refusal, setRefusal] = useState<{ key: string; dates: SeriesDate[] } | null>(null);
  const [tries, setTries] = useState(0);
  const [choices, setChoices] = useState<Record<string, { situation: string; choice: Choice }>>({});

  useEffect(() => {
    if (!key) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.post<SeriesCheckAnswer>('/appointments/series/check', JSON.parse(key));
        if (current) setAnswer({ key, dates: data.dates, error: '' });
      } catch (err) {
        if (current) setAnswer({ key, dates: null, error: apiError(err, loadFailed) });
      }
    }, WAIT_MS);
    return () => { current = false; clearTimeout(timer); };
  }, [key, tries, apiError, loadFailed]);

  const refused = !!key && refusal?.key === key;
  // The last answer stays in view while the next is on its way.
  const dates = !key ? null : refused ? refusal.dates : answer.dates;
  const waiting = !!key && !refused && key !== answer.key;
  const error = !refused && key === answer.key ? answer.error : '';

  const choiceOf = (date: SeriesDate) =>
    (choices[date.date]?.situation === situation(date) ? choices[date.date].choice : undefined);
  const choose = (chosen: SeriesDate[], choice: Choice) => setChoices((old) => ({
    ...old,
    ...Object.fromEntries(chosen.map((date) => [date.date, { situation: situation(date), choice }])),
  }));

  const all = dates ?? [];
  const skip = all.filter((date) => date.outcome === 'blocked' || (date.outcome === 'warn' && choiceOf(date) === 'skip'));
  const anyway = all.filter((date) => date.outcome === 'warn' && choiceOf(date) === 'book');
  const undecided = all.filter((date) => date.outcome === 'warn' && !choiceOf(date)).length;

  return {
    dates,
    waiting,
    error,
    refused,
    choiceOf,
    choose,
    undecided,
    kept: all.length - skip.length - undecided,
    /** Everything is answered and chosen, so saving may go ahead. */
    ready: !!dates && !waiting && !error && !undecided,
    chosen: { skip: skip.map((date) => date.date), book_anyway: anyway.map((date) => date.date) },
    retry: () => {
      setAnswer({ key: '', dates: null, error: '' });
      setTries((count) => count + 1);
    },
    /** True when a failed save was refused for its dates, which are then shown. */
    refuse: (err: unknown) => {
      const found = datesOfClash(err);
      if (found) setRefusal({ key, dates: found });
      return !!found;
    },
  };
}

export type Series = ReturnType<typeof useSeries>;
