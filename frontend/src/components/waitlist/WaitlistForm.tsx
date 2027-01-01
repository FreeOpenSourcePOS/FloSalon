'use client';

/** Adds someone to the waitlist or changes their entry. Mount it anew for each. */
import { Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { addDays } from '@shared/calendar';
import { WAITLIST_LIMITS, type WaitlistEntry, type WaitlistRequest } from '@shared/daily-types';
import { problemOf, useFailure } from '@/components/appointments/api';
import { ClientFields } from '@/components/appointments/ClientFields';
import type { Choices, Schedule } from '@/components/appointments/model';
import { ableStaff } from '@/components/appointments/PersonSelect';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import api from '@/lib/api';
import { clientOf, type WaitlistDraft } from './booking';

export function WaitlistForm({ entry, draft, today, schedule, choices, onSaved }: {
  /** Null for a new one. */
  entry: WaitlistEntry | null;
  draft?: WaitlistDraft;
  today: string;
  schedule: Schedule;
  choices: Choices;
  onSaved: () => void;
}) {
  const t = useTranslations('daily');
  const tc = useTranslations('common');
  const tcal = useTranslations('calendar');
  const tn = useTranslations('nav');
  const ts = useTranslations('schedule');
  const failure = useFailure();
  const [version, setVersion] = useState(entry?.version);
  const [client, setClient] = useState(() => (entry ? clientOf(entry) : draft?.client ?? { id: null, name: '', phone: '', notes: null }));
  const [services, setServices] = useState(() => entry?.services.map((service) => service.id) ?? draft?.serviceIds ?? []);
  const [staff, setStaff] = useState(entry?.staff_id ?? draft?.staffId ?? '');
  const [from, setFrom] = useState(entry?.date_from ?? (draft?.date || today));
  const [to, setTo] = useState(entry?.date_to ?? (draft?.date || today));
  const [times, setTimes] = useState({ from: entry?.time_from ?? '', to: entry?.time_to ?? '' });
  const [note, setNote] = useState(entry?.note ?? '');
  const [saving, setSaving] = useState(false);

  const nameOf = (id: string) => choices.products.find((one) => one.id === id)?.name
    ?? entry?.services.find((one) => one.id === id)?.name ?? '';
  const able = schedule.staff.filter((person) => person.id === staff
    || services.every((id) => ableStaff(id, schedule, choices).some((other) => other.id === person.id)) && person.does_services && !person.left_on);
  // Dates that passed stay acceptable as long as they are not changed.
  const datesChanged = !entry || from !== entry.date_from || to !== entry.date_to;
  const toProblem = !to || !from ? undefined : to < from ? ts('endBeforeStart')
    : datesChanged && to < today ? t('dayPassed') : undefined;
  const timeProblem = !!times.from !== !!times.to ? t('bothTimes') : times.from > times.to ? t('lastTimeEarly') : undefined;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!services.length) return void toast.error(tcal('serviceMissing'));
    const body: WaitlistRequest = {
      ...(client.id ? { customer_id: client.id } : { customer_id: null, customer_name: client.name, customer_phone: client.phone }),
      service_ids: services,
      staff_id: staff || null,
      date_from: from,
      date_to: to,
      time_from: times.from || null,
      time_to: times.to || null,
      note,
    };
    setSaving(true);
    try {
      if (entry) await api.put(`/waitlist/${entry.id}`, { ...body, version });
      else await api.post('/waitlist', body);
      toast.success(tc('saved'));
      onSaved();
    } catch (err) {
      const problem = problemOf(err);
      // Saving again keeps what was typed over theirs.
      if (problem?.code === 'stale') setVersion((problem.current as unknown as WaitlistEntry).version);
      toast.error(failure(err));
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <ClientFields client={client} record={null} onChange={setClient} />

      <div className="space-y-2">
        <h3 className="text-sm font-medium">{tn('services')}</h3>
        {services.length > 0 && (
          <ol className="divide-y divide-border rounded-xl border border-border">
            {services.map((id, index) => (
              <li key={index} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{nameOf(id)}</span>
                <IconButton icon={Trash2} label={tc('remove')} name={nameOf(id)} destructive onClick={() => setServices(services.filter((_, at) => at !== index))} />
              </li>
            ))}
          </ol>
        )}
        <Select
          aria-label={tcal('addService')}
          value=""
          disabled={services.length >= WAITLIST_LIMITS.maxServices}
          onChange={(e) => { if (e.target.value) setServices([...services, e.target.value]); }}
        >
          <option value="">{tcal('addService')}</option>
          {choices.products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
        </Select>
      </div>

      <Field label={ts('staffMember')} htmlFor="waitlist_staff">
        <Select id="waitlist_staff" value={staff} onChange={(e) => setStaff(e.target.value)}>
          <option value="">{t('anyone')}</option>
          {able.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </Select>
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label={t('firstDate')} htmlFor="waitlist_from">
          <Input id="waitlist_from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label={t('lastDate')} htmlFor="waitlist_to">
          <Input id="waitlist_to" type="date" required max={datesChanged ? addDays(today, WAITLIST_LIMITS.maxDaysAhead) : undefined} value={to} problem={toProblem} early onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label={t('earliestTime')} htmlFor="waitlist_time_from">
          <Input id="waitlist_time_from" type="time" required={!!times.to} value={times.from} onChange={(e) => setTimes({ ...times, from: e.target.value })} />
        </Field>
        <Field label={t('latestTime')} htmlFor="waitlist_time_to" hint={t('timesHint')}>
          <Input id="waitlist_time_to" type="time" required={!!times.from} value={times.to} problem={timeProblem} early onChange={(e) => setTimes({ ...times, to: e.target.value })} />
        </Field>
      </div>

      <Field label={tcal('note')} htmlFor="waitlist_note">
        <Textarea id="waitlist_note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>

      <Button type="submit" size="lg" className="w-full" disabled={saving}>{entry ? tc('save') : t('add')}</Button>
    </form>
  );
}
