import axios from 'axios';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { Schedule } from '@/components/appointments/model';
import { useApiError } from '@/hooks/useApiError';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import type { Visit } from '@/lib/types';

/** As the server answers a person's own work: no prices, tickets or other people's lines. */
export type MyVisit = Omit<Visit, 'order_ids'>;

export interface MyDay {
  /** The day that was asked for; empty for today. */
  asked: string;
  date: string;
  today: string;
  visits: MyVisit[];
  schedule: Schedule;
}

/**
 * The signed-in person's own day, kept fresh. What was read last stays when the salon computer cannot be
 * reached, and only in memory: nothing about clients is stored on the phone.
 */
export function useMyDay(day: string) {
  const t = useTranslations('myday');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [data, setData] = useState<MyDay | null>(null);
  const [failure, setFailure] = useState<{ asked: string; text: string } | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const { data: list } = await api.get('/appointments', { params: { mine: 1, ...(day ? { start_date: day } : {}) } });
      const { data: schedule } = await api.get('/schedule', { params: { from: list.start_date, to: list.start_date } });
      if (id !== latest.current) return;
      setData({ asked: day, date: list.start_date, today: list.today, visits: list.appointments, schedule });
      setFailure(null);
    } catch (err) {
      if (id !== latest.current) return;
      setFailure({ asked: day, text: axios.isAxiosError(err) && !err.response ? t('offline') : apiError(err, tc('loadFailed')) });
    }
  }, [day, apiError, t, tc]);

  useEffect(() => {
    void load();
    // A phone that slept may have missed changes, and it may be another day by now.
    const woke = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', woke);
    // Answers still on their way are for a page or day that is gone.
    const asks = latest;
    return () => {
      asks.current++;
      document.removeEventListener('visibilitychange', woke);
    };
  }, [load]);

  useLive(['visits', 'schedule', 'staff'], () => void load());

  // What failed for another day says nothing about this one.
  return { data, failed: failure?.asked === day ? failure.text : '', reload: load };
}
