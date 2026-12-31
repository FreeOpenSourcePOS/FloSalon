'use client';

/** The week of everyone: how many visits each day has. */
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { cn } from '@/lib/utils';
import type { Visit } from '@/lib/types';
import { isGone } from './status';

export function WeekCounts({ dates, visits, today, onDay }: {
  dates: string[];
  visits: Visit[];
  today: string;
  onDay: (date: string) => void;
}) {
  const t = useTranslations('calendar');
  const { fullDate, number } = useFormat();
  return (
    <ul className="grid content-start gap-3 sm:grid-cols-4 xl:grid-cols-7">
      {dates.map((date) => {
        const count = visits.filter((visit) => visit.business_date === date && !isGone(visit.visit_status)).length;
        return (
          <li key={date}>
            <button
              type="button"
              onClick={() => onDay(date)}
              className={cn(
                'flex h-full w-full flex-col gap-2 rounded-2xl border bg-card p-4 text-start shadow-sm outline-none transition-colors hover:bg-secondary focus-visible:ring-[3px] focus-visible:ring-ring/50',
                date === today ? 'border-primary' : 'border-border',
              )}
            >
              <span className="text-sm text-muted-foreground">{fullDate(date)}</span>
              <span className="text-3xl font-bold tabular-nums">{number(count)}</span>
              <span className="sr-only">{t('title')}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
