'use client';

/** Every date of a series: what it would meet, and what to do about the ones that clash. */
import { Ban, Check, TriangleAlert } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslations } from 'use-intl';
import type { SeriesDate } from '@shared/daily-types';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormat } from '@/hooks/useFormat';
import { cn } from '@/lib/utils';
import { useWallTime } from '../status';
import type { Choice, Series } from './useSeries';

/** Up to this many are all shown in order; beyond it the free ones are folded away. */
const SHORT = 8;

/** `book`: a new booking, whose first appointment is not listed. `add`: copies of a saved one. `change`: later ones. */
export type Mode = 'book' | 'add' | 'change';

function DateRow({ date, series }: { date: SeriesDate; series: Series }) {
  const t = useTranslations('repeat');
  const tc = useTranslations('calendar');
  const { fullDate } = useFormat();
  const time = useWallTime();
  const who = [...new Set(date.staff_names.filter(Boolean))].join(', ');
  const Icon = date.outcome === 'free' ? Check : date.outcome === 'warn' ? TriangleAlert : Ban;
  const reasons = [...new Set(date.clashes.map((clash) => tc(`clash.${clash.type}`))), ...(date.nobody_free ? [tc('nobodyFree')] : [])];
  return (
    <li className="space-y-1.5 px-3 py-2">
      <div className="flex gap-2">
        <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', date.outcome === 'warn' ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground')} />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{fullDate(date.date)}</p>
          <p className="text-xs text-muted-foreground"><bdi>{time(date.local_start)}</bdi>{who && ` · ${who}`}</p>
          {date.outcome === 'free' && <p className="text-xs">{t('free')}</p>}
          {date.outcome === 'blocked' && <p className="text-xs font-semibold">{t('leftOut')}</p>}
          {reasons.map((reason) => <p key={reason} className="text-xs">{reason}</p>)}
        </div>
      </div>
      {date.outcome === 'warn' && (
        <Segmented<Choice | ''>
          label={t('choiceFor', { date: fullDate(date.date) })}
          value={series.choiceOf(date) ?? ''}
          onChange={(value) => { if (value) series.choose([date], value); }}
          options={[{ value: 'book', label: tc('bookAnyway') }, { value: 'skip', label: t('leaveOut') }]}
          className="ms-6 flex flex-wrap"
        />
      )}
    </li>
  );
}

function Rows({ dates, series }: { dates: SeriesDate[]; series: Series }) {
  return (
    <ul className="divide-y divide-border rounded-xl border border-border text-sm">
      {dates.map((date) => <DateRow key={date.date} date={date} series={series} />)}
    </ul>
  );
}

export function SeriesDates({ series, mode }: { series: Series; mode: Mode }) {
  const t = useTranslations('repeat');
  const th = useTranslations('schedule');
  const { number } = useFormat();
  const refusal = useRef<HTMLParagraphElement>(null);
  const { dates, refused } = series;

  useEffect(() => {
    if (refused) refusal.current?.focus();
  }, [refused]);

  if (series.error) {
    return (
      <Notice role="status">
        <span className="min-w-0 flex-1">{series.error}</span>
        <Button type="button" size="sm" variant="outline" onClick={series.retry}>{th('retry')}</Button>
      </Notice>
    );
  }
  if (!dates) return series.waiting ? <Skeleton className="h-24 rounded-xl" /> : null;

  const warned = dates.filter((date) => date.outcome === 'warn');
  const short = dates.length <= SHORT;
  const shown = short ? dates : dates.filter((date) => date.outcome !== 'free');
  const folded = short ? [] : dates.filter((date) => date.outcome === 'free');
  // The first appointment, or the one being changed, is not in the list but is counted.
  const first = mode === 'add' ? 0 : 1;
  const total = () => {
    if (series.kept || series.undecided) {
      return t(mode === 'change' ? 'toChange' : 'toBook', { count: number(series.kept + first), total: number(dates.length + first) });
    }
    return t(mode === 'book' ? 'onlyFirst' : mode === 'add' ? 'noneToAdd' : 'onlyThis');
  };

  return (
    <section aria-label={t('dates')} aria-busy={series.waiting} className={cn('space-y-2', series.waiting && 'opacity-60')}>
      {refused && (
        <p ref={refusal} tabIndex={-1} role="alert" className="rounded text-sm font-medium text-destructive outline-none">{t('refused')}</p>
      )}
      {shown.length > 0 && <Rows dates={shown} series={series} />}
      {folded.length > 0 && (
        <details>
          <summary className="cursor-pointer rounded py-1 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            {t('freeDates', { count: number(folded.length) })}
          </summary>
          <Rows dates={folded} series={series} />
        </details>
      )}
      {warned.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {series.undecided > 0 && <p role="status" className="w-full text-sm font-medium">{t('needChoice', { count: number(series.undecided) })}</p>}
          <Button type="button" size="sm" variant="outline" onClick={() => series.choose(warned, 'skip')}>{t('leaveAll')}</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => series.choose(warned, 'book')}>{t('bookAll')}</Button>
        </div>
      )}
      <p role="status" className="text-sm font-semibold">{total()}</p>
    </section>
  );
}
