/** Says what a save that concerned a series did. */
import { useCallback } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { SeriesResult } from '@shared/daily-types';
import { useFormat } from '@/hooks/useFormat';
import type { BookingRepeat } from './useBookingRepeat';

export function useSavedToast() {
  const t = useTranslations('repeat');
  const tc = useTranslations('common');
  const { number } = useFormat();
  return useCallback((repeat: BookingRepeat, series: SeriesResult | null | undefined) => {
    if (repeat.repeating) {
      // No series is made when every copy is left out.
      const skipped = series?.skipped ?? repeat.pattern.rule!.count - 1;
      toast.success(t('booked', { booked: number(1 + (series?.changed ?? 0)), skipped: number(skipped) }));
    } else if (repeat.following && series) {
      toast.success(t('changed', { changed: number(1 + series.changed), skipped: number(series.skipped) }));
    } else toast.success(tc('saved'));
  }, [t, tc, number]);
}
