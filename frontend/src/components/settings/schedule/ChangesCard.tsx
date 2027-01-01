'use client';

import { CalendarOff, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { ShiftBreak } from '@shared/scheduling-types';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { DateInput } from '@/components/ui/date-input';
import { EmptyState } from '@/components/ui/empty-state';
import { Check, Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { Breaks, TimeRange, useDayProblem, type Saved, type Schedule } from './shared';

const KIND_TEXT = { leave: 'leave', closed: 'closedDay', blocked: 'blocked', break: 'break' } as const;

export default function ChangesCard({ data, onSaved }: { data: Schedule; onSaved: Saved }) {
  const t = useTranslations('schedule');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { date, time } = useFormat();
  const [adding, setAdding] = useState(false);

  const nameOf = (id: string | null) => [...data.staff, ...data.resources].find((row) => row.id === id)?.name;
  const rows = [
    ...data.blocks.filter((block) => block.last_date >= data.today).map((block) => ({
      key: block.id,
      from: block.first_date,
      when: [
        date(block.first_date),
        block.last_date !== block.first_date ? `– ${date(block.last_date)}` : '',
        block.whole_day ? '' : `${time(block.starts_at)}–${time(block.ends_at)}`,
      ],
      what: [t(KIND_TEXT[block.kind]), nameOf(block.staff_id ?? block.resource_id), block.reason],
      url: `/schedule/blocks/${block.id}`,
    })),
    ...data.shift_changes.filter((change) => change.date >= data.today).map((change) => ({
      key: `${change.staff_id} ${change.date}`,
      from: change.date,
      when: [date(change.date)],
      what: [change.off ? t('dayOff') : `${change.starts}–${change.ends}`, nameOf(change.staff_id)],
      url: `/schedule/staff/${change.staff_id}/days/${change.date}`,
    })),
  ].sort((a, b) => a.from.localeCompare(b.from));

  async function remove(url: string) {
    if (!confirm(t('confirmRemove'))) return;
    try {
      const { data: result } = await api.delete(url);
      onSaved(result.affected);
    } catch (error) {
      toast.error(apiError(error, tc('saveFailed')));
    }
  }

  return (
    <Section icon={CalendarOff} color="amber" title={t('changes')}
      action={<Button size="sm" onClick={() => setAdding(true)}><Plus aria-hidden="true" className="size-4" /> {tc('add')}</Button>}>
      {!rows.length ? <EmptyState icon={CalendarOff} text={t('noChanges')} /> : (
        <ul>
          {rows.map((row) => {
            const when = row.when.filter(Boolean).join(' ');
            const what = row.what.filter(Boolean).join(' · ');
            return (
              <li key={row.key} className="flex items-center gap-3 border-b border-border px-5 py-2.5 text-sm last:border-b-0">
                <div className="flex min-w-0 flex-1 flex-wrap gap-x-4">
                  <span className="font-medium tabular-nums sm:w-64">{when}</span>
                  <span className="min-w-0 break-words text-muted-foreground">{what}</span>
                </div>
                <IconButton icon={Trash2} label={tc('remove')} name={`${when} ${what}`} destructive onClick={() => remove(row.url)} />
              </li>
            );
          })}
        </ul>
      )}
      <Modal open={adding} onClose={() => setAdding(false)} title={t('changes')}>
        <ChangeForm data={data} onSaved={(affected) => { setAdding(false); onSaved(affected); }} />
      </Modal>
    </Section>
  );
}

type Type = 'leave' | 'closed' | 'blocked' | 'hours';

function ChangeForm({ data, onSaved }: { data: Schedule; onSaved: Saved }) {
  const t = useTranslations('schedule');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const dayProblem = useDayProblem();
  const staff = data.staff.filter((person) => !person.left_on);
  const [type, setType] = useState<Type>('leave');
  const [who, setWho] = useState('');
  const [from, setFrom] = useState(data.today);
  const [to, setTo] = useState(data.today);
  const [part, setPart] = useState(false);
  const [times, setTimes] = useState({ starts: '09:00', ends: '13:00' });
  const [off, setOff] = useState(false);
  const [breaks, setBreaks] = useState<ShiftBreak[]>([]);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  // Blocked time can be on a room or some equipment; leave and hours only on a person.
  const targets = type === 'blocked' ? [...staff, ...data.resources] : staff;
  const target = targets.find((row) => row.id === who) ?? targets[0];
  const partDay = part && type !== 'closed' && type !== 'hours';
  const ranged = type !== 'hours' && !partDay;
  const endProblem = ranged && to < from ? t('endBeforeStart') : undefined;
  const timeProblem = type === 'hours'
    ? (off ? undefined : dayProblem({ ...times, breaks }))
    : (partDay && times.starts === times.ends ? t('sameTimes') : undefined);
  const needsTarget = type !== 'closed';

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const { data: result } = type === 'hours'
        ? await api.put(`/schedule/staff/${target.id}/days/${from}`, off ? { off } : { ...times, breaks })
        : await api.post('/schedule/blocks', {
          kind: type,
          staff_id: needsTarget && staff.some((person) => person.id === target.id) ? target.id : null,
          resource_id: needsTarget && data.resources.some((resource) => resource.id === target.id) ? target.id : null,
          date: from,
          end_date: ranged ? to : from,
          ...(partDay ? { start_time: times.starts, end_time: times.ends } : {}),
          reason,
        });
      toast.success(tc('saved'));
      onSaved(result.affected);
    } catch (error) {
      toast.error(apiError(error, tc('saveFailed')));
      setSaving(false);
    }
  }

  const dateField = (id: string, label: string, value: string, onChange: (value: string) => void) => (
    <Field label={label} htmlFor={id}>
      <DateInput id={id} className="w-full" value={value} min={data.today} required
        pickerLabel={t('openDate')} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );

  return (
    <form onSubmit={save} className="space-y-4">
      <Field label={t('type')} htmlFor="change_type">
        <Select id="change_type" value={type} onChange={(event) => setType(event.target.value as Type)}>
          <option value="leave">{t('leave')}</option>
          <option value="closed">{t('closedDay')}</option>
          <option value="blocked">{t('blocked')}</option>
          <option value="hours">{t('otherHours')}</option>
        </Select>
      </Field>
      {needsTarget && (target ? (
        <Field label={type === 'blocked' ? t('who') : t('staffMember')} htmlFor="change_who">
          <Select id="change_who" value={target.id} onChange={(event) => setWho(event.target.value)}>
            {targets.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </Select>
        </Field>
      ) : <p className="text-sm text-muted-foreground">{t('noStaff')}</p>)}
      <div className="grid gap-3 sm:grid-cols-2">
        {dateField('change_from', ranged ? t('from') : t('date'), from, (value) => { setFrom(value); if (to < value) setTo(value); })}
        {ranged && dateField('change_to', t('to'), to, setTo)}
      </div>
      <p aria-live="polite" className="text-xs font-medium text-destructive">{endProblem}</p>
      {type === 'hours' && <Check id="change_off" label={t('notWorking')} checked={off} onChange={setOff} />}
      {(type === 'leave' || type === 'blocked') && <Check id="change_part" label={t('partDay')} checked={part} onChange={setPart} />}
      {(partDay || (type === 'hours' && !off)) && (
        <div className="space-y-2">
          <TimeRange id="change" name={t('date')} startLabel={t('starts')} endLabel={t('ends')}
            starts={times.starts} ends={times.ends} invalid={!!timeProblem} onChange={setTimes} />
          {type === 'hours' && <Breaks id="change" name={t('date')} breaks={breaks} invalid={!!timeProblem} onChange={setBreaks} />}
          <p aria-live="polite" className="text-xs font-medium text-destructive">{timeProblem}</p>
        </div>
      )}
      {type !== 'hours' && (
        <Field label={t('reason')} htmlFor="change_reason">
          <Input id="change_reason" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} />
        </Field>
      )}
      <Button type="submit" size="lg" className="w-full" disabled={saving || !!endProblem || !!timeProblem || (needsTarget && !target)}>
        {tc('save')}
      </Button>
    </form>
  );
}
