'use client';

import { Users } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { ShiftBreak } from '@shared/scheduling-types';
import { runsIntoNextDay } from '@shared/working-time';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Check, Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { Breaks, DayRow, TimeRange, useDayProblem, useWeekdayName, WEEK, type Saved, type Schedule } from './shared';

interface Day { weekday: number; on: boolean; starts: string; ends: string; breaks: ShiftBreak[] }

export default function StaffHoursCard({ data, onSaved }: { data: Schedule; onSaved: Saved }) {
  const t = useTranslations('schedule');
  const staff = data.staff.filter((person) => !person.left_on)
    .sort((a, b) => Number(b.does_services) - Number(a.does_services));
  const [selected, setSelected] = useState('');
  const person = staff.find((row) => row.id === selected) ?? staff[0];

  return (
    <Section icon={Users} color="violet" title={t('staffHours')}>
      {!person ? <EmptyState icon={Users} text={t('noStaff')} /> : (
        <>
          <div className="px-5 pt-4">
            <Field label={t('staffMember')} htmlFor="hours_staff" className="max-w-xs">
              <Select id="hours_staff" value={person.id} onChange={(event) => setSelected(event.target.value)}>
                {staff.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
              </Select>
            </Field>
          </div>
          <Week key={person.id} staffId={person.id} data={data} onSaved={onSaved} />
        </>
      )}
    </Section>
  );
}

function Week({ staffId, data, onSaved }: { staffId: string; data: Schedule; onSaved: Saved }) {
  const t = useTranslations('schedule');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const weekdayName = useWeekdayName();
  const dayProblem = useDayProblem();
  const pattern = data.shift_patterns.filter((row) => row.staff_id === staffId);
  const [same, setSame] = useState(!pattern.length);
  const [days, setDays] = useState<Day[]>(() => data.opening_hours.map((hours) => {
    const row = pattern.find((found) => found.weekday === hours.weekday);
    return {
      weekday: hours.weekday,
      on: pattern.length ? !!row : !hours.closed,
      starts: row?.starts ?? hours.opens,
      ends: row?.ends ?? hours.closes,
      breaks: row?.breaks ?? [],
    };
  }));
  const [saving, setSaving] = useState(false);

  const working = days.filter((day) => day.on);
  const overlapping = runsIntoNextDay(working);
  const problem = (day: Day) => dayProblem(day) ?? (overlapping.includes(day.weekday) ? t('nextShift') : undefined);
  const blocked = !same && (!working.length || working.some((day) => problem(day)));
  const change = (weekday: number, changes: Partial<Day>) =>
    setDays((rows) => rows.map((row) => (row.weekday === weekday ? { ...row, ...changes } : row)));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const { data: result } = await api.put(`/schedule/staff/${staffId}/week`, {
        days: same ? [] : working.map(({ weekday, starts, ends, breaks }) => ({ weekday, starts, ends, breaks })),
      });
      toast.success(tc('saved'));
      onSaved(result.affected);
    } catch (error) {
      toast.error(apiError(error, tc('saveFailed')));
    }
    setSaving(false);
  }

  return (
    <form onSubmit={save}>
      <div className="border-b border-border px-5 py-3">
        <Check id="hours_same" label={t('sameAsOpening')} checked={same} onChange={setSame} />
      </div>
      {!same && WEEK.map((weekday) => {
        const day = days[weekday];
        const name = weekdayName(weekday);
        return (
          <DayRow key={weekday} id={`works_${weekday}`} name={name} on={day.on} onLabel={t('works')} offText={t('dayOff')}
            onToggle={(on) => change(weekday, { on })} problem={problem(day)}>
            <TimeRange id={`shift_${weekday}`} name={name} startLabel={t('starts')} endLabel={t('ends')}
              starts={day.starts} ends={day.ends} invalid={!!problem(day)} onChange={(times) => change(weekday, times)} />
            <Breaks id={`shift_${weekday}`} name={name} breaks={day.breaks} invalid={!!problem(day)} onChange={(breaks) => change(weekday, { breaks })} />
          </DayRow>
        );
      })}
      <div className="flex flex-wrap items-center gap-3 border-t border-border px-5 py-3">
        <Button type="submit" disabled={saving || blocked}>{tc('save')}</Button>
        <p aria-live="polite" className="text-xs font-medium text-destructive">{!same && !working.length ? t('noDays') : null}</p>
      </div>
    </form>
  );
}
