'use client';

/** "3 of 8" with the repeat sign, for a visit of a series. */
import { Repeat } from 'lucide-react';
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';
import type { SeriesPlace } from '@shared/daily-types';
import { useFormat } from '@/hooks/useFormat';
import { cn } from '@/lib/utils';

/** The words for it. A cancelled one has no place in the count. */
export function useSeriesWords() {
  const t = useTranslations('repeat');
  const { number } = useFormat();
  return useCallback((series: SeriesPlace) => {
    const place = series.position ? t('position', { position: number(series.position), total: number(series.total) }) : '';
    return { place, label: [t('series'), place].filter(Boolean).join(', ') };
  }, [t, number]);
}

export function SeriesTag({ series, compact, className }: { series?: SeriesPlace | null; compact?: boolean; className?: string }) {
  const words = useSeriesWords();
  if (!series) return null;
  const { place, label } = words(series);
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 whitespace-nowrap', className)} title={label}>
      <Repeat aria-hidden="true" className="size-3 shrink-0" />
      {!compact && place && <span aria-hidden="true">{place}</span>}
      <span className="sr-only">{label}</span>
    </span>
  );
}
