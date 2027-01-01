'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import ChangesCard from './schedule/ChangesCard';
import HoursCard from './schedule/HoursCard';
import ResourcesCard from './schedule/ResourcesCard';
import type { Affected, Schedule } from './schedule/shared';
import StaffHoursCard from './schedule/StaffHoursCard';

const DAY_MS = 86_400_000;
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export default function ScheduleTab() {
  const t = useTranslations('schedule');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { dateTime, number } = useFormat();
  const [data, setData] = useState<Schedule | null>(null);
  const [failed, setFailed] = useState('');
  const [affected, setAffected] = useState<Affected | null>(null);
  const notice = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    // From yesterday, because the store's day can be behind this computer's, and two years ahead.
    const from = Date.now() - DAY_MS;
    try {
      const res = await api.get('/schedule', { params: { from: isoDate(from), to: isoDate(from + 732 * DAY_MS) } });
      setData(res.data);
      setFailed('');
    } catch (error) {
      setFailed(apiError(error, tc('loadFailed')));
    }
  }, [apiError, tc]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    notice.current?.focus();
  }, [affected]);

  const onSaved = (result?: Affected) => {
    setAffected(result?.count ? result : null);
    load();
  };

  const retry = failed && (
    <Notice role="status">
      <span className="min-w-0 flex-1">{failed}</span>
      <Button size="sm" variant="outline" onClick={load}>{t('retry')}</Button>
    </Notice>
  );
  if (!data) return retry || <Skeleton className="h-96 rounded-2xl" />;

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">{t('defaults')}</p>
      {retry}
      {affected && (
        <div ref={notice} tabIndex={-1} className="rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <Notice role="status">
            <span className="min-w-0 flex-1 font-medium">{t('attention', { count: number(affected.count) })}</span>
            <Button size="sm" variant="ghost" onClick={() => setAffected(null)}>{tc('close')}</Button>
            <ul className="w-full space-y-0.5">
              {affected.visits.map((visit) => (
                <li key={visit.id}>{[dateTime(visit.starts_at), visit.customer_name, visit.staff_name].filter(Boolean).join(' · ')}</li>
              ))}
              {affected.count > affected.visits.length && <li>{t('more', { count: number(affected.count - affected.visits.length) })}</li>}
            </ul>
          </Notice>
        </div>
      )}
      <HoursCard initial={data.opening_hours} onSaved={onSaved} />
      <StaffHoursCard data={data} onSaved={onSaved} />
      <ChangesCard data={data} onSaved={onSaved} />
      <ResourcesCard data={data} onSaved={onSaved} />
    </div>
  );
}
