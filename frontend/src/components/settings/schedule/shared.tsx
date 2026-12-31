'use client';

import { Plus, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import type { OpeningHours, Resource, ShiftBreak, ShiftChange, ShiftPattern, StaffMember, TimeBlock } from '@shared/scheduling-types';
import { dayProblem, type DayHours, type DayProblem } from '@shared/working-time';
import { Button } from '@/components/ui/button';
import { Check } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { usePrefsStore } from '@/store/prefs';

export interface Schedule {
  today: string;
  staff: StaffMember[];
  resources: (Resource & { version: number })[];
  opening_hours: OpeningHours[];
  shift_patterns: ShiftPattern[];
  shift_changes: ShiftChange[];
  blocks: (TimeBlock & { reason: string | null; first_date: string; last_date: string; whole_day: boolean })[];
}

export interface Affected {
  count: number;
  visits: { id: string; business_date: string; starts_at: string; customer_name: string; staff_name: string | null }[];
}

/** Reloads the tab and, after a save that can affect visits, shows which. */
export type Saved = (affected?: Affected) => void;

/** Monday first. 0 is Sunday. */
export const WEEK = [1, 2, 3, 4, 5, 6, 0];

export function useWeekdayName() {
  const language = usePrefsStore((state) => state.language);
  // 1 January 2023 was a Sunday.
  return (weekday: number) => new Intl.DateTimeFormat(language, { weekday: 'long', timeZone: 'UTC' })
    .format(Date.UTC(2023, 0, 1 + weekday));
}

const PROBLEM_TEXT: Record<DayProblem, 'sameTimes' | 'breakOutside' | 'breakOverlap'> = {
  same_times: 'sameTimes', break_outside: 'breakOutside', break_overlap: 'breakOverlap',
};

/** What to say about one day's times, or nothing while a field is still empty. */
export function useDayProblem() {
  const t = useTranslations('schedule');
  return (day: DayHours) => {
    const filled = [day, ...day.breaks].every((span) => span.starts && span.ends);
    const problem = filled ? dayProblem(day) : null;
    return problem ? t(PROBLEM_TEXT[problem]) : undefined;
  };
}

function TimeInput({ id, label, value, invalid, onChange }: {
  id: string; label: string; value: string; invalid?: boolean; onChange: (value: string) => void;
}) {
  return (
    <Input id={id} type="time" aria-label={label} value={value} required className="w-32"
      onChange={(event) => onChange(event.target.value)} {...(invalid ? { 'aria-invalid': true } : {})} />
  );
}

/** Two times. An end before the start is on the next day, and says so. */
export function TimeRange({ id, name, startLabel, endLabel, starts, ends, invalid, onChange }: {
  id: string; name: string; startLabel: string; endLabel: string; starts: string; ends: string; invalid?: boolean;
  onChange: (times: { starts: string; ends: string }) => void;
}) {
  const t = useTranslations('schedule');
  return (
    <div className="flex flex-wrap items-center gap-2">
      <TimeInput id={`${id}_starts`} label={`${name}: ${startLabel}`} value={starts} invalid={invalid} onChange={(value) => onChange({ starts: value, ends })} />
      <span aria-hidden="true">–</span>
      <TimeInput id={`${id}_ends`} label={`${name}: ${endLabel}`} value={ends} invalid={invalid} onChange={(value) => onChange({ starts, ends: value })} />
      {starts && ends && ends < starts && <span className="text-xs text-muted-foreground">{t('nextDay')}</span>}
    </div>
  );
}

export function Breaks({ id, name, breaks, invalid, onChange }: {
  id: string; name: string; breaks: ShiftBreak[]; invalid?: boolean; onChange: (breaks: ShiftBreak[]) => void;
}) {
  const t = useTranslations('schedule');
  return (
    <div className="flex flex-col items-start gap-2">
      {breaks.map((pause, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted-foreground">{t('break')}</span>
          <TimeRange id={`${id}_break${index}`} name={`${name}, ${t('break')}`} startLabel={t('starts')} endLabel={t('ends')}
            starts={pause.starts} ends={pause.ends} invalid={invalid}
            onChange={(times) => onChange(breaks.map((row, i) => (i === index ? times : row)))} />
          <IconButton icon={Trash2} label={t('removeBreak')} name={name} destructive onClick={() => onChange(breaks.filter((_, i) => i !== index))} />
        </div>
      ))}
      <Button type="button" variant="ghost" size="sm" onClick={() => onChange([...breaks, { starts: '13:00', ends: '13:30' }])}>
        <Plus aria-hidden="true" className="size-4" /> {t('addBreak')}
      </Button>
    </div>
  );
}

/** One weekday: whether it is worked, its times and what is wrong with them. */
export function DayRow({ id, name, on, onLabel, offText, onToggle, problem, action, children }: {
  id: string; name: string; on: boolean; onLabel: string; offText: string; onToggle: (on: boolean) => void;
  problem?: string; action?: ReactNode; children: ReactNode;
}) {
  return (
    <fieldset className="border-b border-border px-5 py-3 last:border-b-0">
      <legend className="sr-only">{name}</legend>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <span aria-hidden="true" className="w-28 pt-2 text-sm font-medium">{name}</span>
        <div className="w-24 pt-2"><Check id={id} label={onLabel} checked={on} onChange={onToggle} /></div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {on ? children : <span className="pt-2 text-sm text-muted-foreground">{offText}</span>}
        </div>
        {action}
      </div>
      <p aria-live="polite" className="text-xs font-medium text-destructive">{on ? problem : null}</p>
    </fieldset>
  );
}
