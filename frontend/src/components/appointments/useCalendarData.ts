import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiError } from '@/hooks/useApiError';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import type { Category, Product, StaffMember, Visit } from '@/lib/types';
import type { Choices, Schedule } from './model';

export interface Loaded {
  today: string;
  from: string;
  to: string;
  visits: Visit[];
  schedule: Schedule;
}

/**
 * The visits and working time of `from` to `to` (the store's business day when `from` is empty), kept
 * fresh by live updates. What is on screen stays until the next answer is there, so nothing jumps.
 */
export function useCalendarData(from: string, to: string, failedText: string) {
  const apiError = useApiError();
  const [data, setData] = useState<Loaded | null>(null);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [failed, setFailed] = useState('');
  const latest = useRef(0);

  const load = useCallback(async () => {
    const id = ++latest.current;
    try {
      const { data: list } = await api.get('/appointments', { params: from ? { start_date: from, end_date: to } : {} });
      const { data: schedule } = await api.get('/schedule', { params: { from: list.start_date, to: list.end_date } });
      if (id !== latest.current) return;
      setData({ today: list.today, from: list.start_date, to: list.end_date, visits: list.appointments, schedule });
      setFailed('');
    } catch (err) {
      if (id === latest.current) setFailed(apiError(err, failedText));
    }
  }, [from, to, apiError, failedText]);

  const loadChoices = useCallback(async () => {
    try {
      const [staff, products, categories] = await Promise.all([
        api.get('/staff', { params: { active: 'true' } }),
        api.get('/products', { params: { active: 'true', kind: 'service' } }),
        api.get('/categories'),
      ]);
      setChoices({
        staff: staff.data.staff as StaffMember[],
        products: products.data.products as Product[],
        colours: new Map((categories.data.categories as Category[]).flatMap((row) => (row.color ? [[row.id, row.color]] : []))),
      });
    } catch (err) {
      setFailed(apiError(err, failedText));
    }
  }, [apiError, failedText]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadChoices(); }, [loadChoices]);

  const live = useLive(['visits', 'schedule'], () => void load());
  useLive(['staff'], () => { void loadChoices(); void load(); });

  const retry = useCallback(() => { void load(); void loadChoices(); }, [load, loadChoices]);
  return { data, choices, failed, live, reload: load, retry };
}
