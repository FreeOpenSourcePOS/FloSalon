'use client';

import { Clock, Copy } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { OpeningHours } from '@shared/scheduling-types';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { IconButton } from '@/components/ui/icon-button';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { DayRow, TimeRange, useWeekdayName, WEEK, type Saved } from './shared';

export default function HoursCard({ initial, onSaved }: { initial: OpeningHours[]; onSaved: Saved }) {
  const t = useTranslations('schedule');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const weekdayName = useWeekdayName();
  const [hours, setHours] = useState(initial);
  const [saving, setSaving] = useState(false);

  const change = (weekday: number, changes: Partial<OpeningHours>) =>
    setHours((rows) => rows.map((row) => (row.weekday === weekday ? { ...row, ...changes } : row)));
  const problem = (row: OpeningHours) => (!row.closed && row.opens && row.opens === row.closes ? t('sameTimes') : undefined);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const { data } = await api.put('/schedule/hours', { hours });
      toast.success(tc('saved'));
      onSaved(data.affected);
    } catch (error) {
      toast.error(apiError(error, tc('saveFailed')));
    }
    setSaving(false);
  }

  return (
    <Section icon={Clock} color="blue" title={t('opening')}>
      <form onSubmit={save}>
        {WEEK.map((weekday) => {
          const row = hours[weekday];
          const name = weekdayName(weekday);
          return (
            <DayRow key={weekday} id={`open_${weekday}`} name={name} on={!row.closed} onLabel={t('open')} offText={t('closed')}
              onToggle={(open) => change(weekday, { closed: !open })} problem={problem(row)}
              action={<IconButton icon={Copy} label={t('copyAll')} name={name}
                onClick={() => setHours((rows) => rows.map((other) => ({ ...row, weekday: other.weekday })))} />}>
              <TimeRange id={`hours_${weekday}`} name={name} startLabel={t('opens')} endLabel={t('closes')}
                starts={row.opens} ends={row.closes} invalid={!!problem(row)}
                onChange={({ starts, ends }) => change(weekday, { opens: starts, closes: ends })} />
            </DayRow>
          );
        })}
        <div className="border-t border-border px-5 py-3">
          <Button type="submit" disabled={saving || hours.some((row) => problem(row))}>{tc('save')}</Button>
        </div>
      </form>
    </Section>
  );
}
