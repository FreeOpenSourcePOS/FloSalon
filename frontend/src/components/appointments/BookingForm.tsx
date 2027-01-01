'use client';

/**
 * Books a visit or changes one, beside the calendar. The check runs while typing and shows clashes at the
 * line they concern. Mount it anew for each booking.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { dayOfLocal, instantOf, localOf, localOnDay } from '@shared/calendar';
import type { WaitlistEntry } from '@shared/daily-types';
import { ClientAlerts } from '@/components/clients/ClientAlerts';
import { useClientByPhone } from '@/components/clients/useClientByPhone';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { draftFrom, stateFor, type WaitlistDraft } from '@/components/waitlist/booking';
import api from '@/lib/api';
import type { Visit } from '@/lib/types';
import { problemOf, useFailure, type Accept, type PlacedClash } from './api';
import { BookOver, ClashList } from './clash';
import { ClientFields } from './ClientFields';
import { emptyState, isReady, keepMine, newLine, requestOf, stateOf, type FormLine, type FormState } from './formState';
import type { Choices, Schedule } from './model';
import { LaterPart, RepeatPart } from './repeat/BookingParts';
import { useBookingRepeat } from './repeat/useBookingRepeat';
import { useSavedToast } from './repeat/useSavedToast';
import { ServiceLine } from './ServiceLine';
import { StaleNotice } from './StaleNotice';
import { useWallTime } from './status';
import { useCheck } from './useCheck';

/** A free slot that was clicked. A new `at` moves the form there and keeps what was typed. */
export interface Slot {
  date: string;
  time: string;
  staffId: string | null;
  at: number;
}

export interface Request {
  /** The visit to change. */
  editing?: Visit;
  /** A visit to book again. */
  copy?: Visit;
  /** A visit whose group the new one joins. */
  groupWith?: Visit;
  /** A client to start a new booking with. */
  client?: FormState['client'];
  /** Someone booked from the waitlist. */
  waitlist?: WaitlistEntry;
}

export function BookingForm({ request, slot, schedule, choices, reload, onSaved, onWaitlist }: {
  request: Request;
  slot: Slot;
  schedule: Schedule;
  choices: Choices;
  reload: () => Promise<void>;
  onSaved: (visit: Visit, addPerson: boolean) => void;
  onWaitlist: (draft: WaitlistDraft) => void;
}) {
  const t = useTranslations('calendar');
  const td = useTranslations('daily');
  const tc = useTranslations('common');
  const tn = useTranslations('nav');
  const failure = useFailure();
  const time = useWallTime();
  const { timezone, business_day_start: dayStart } = schedule;
  const [base, setBase] = useState(request.editing);
  const [state, setState] = useState<FormState>(() => (request.editing ? stateOf(request.editing, dayStart)
    : request.copy ? stateOf(request.copy, dayStart, { date: slot.date, time: slot.time })
    : request.waitlist ? stateFor(request.waitlist, slot.date, slot.time)
      : { ...emptyState(slot.date, slot.time), ...(request.client ? { client: request.client } : {}) }));
  const [person, setPerson] = useState(slot.staffId);
  const [seen, setSeen] = useState(slot.at);
  const [oneTicket, setOneTicket] = useState(!!request.groupWith?.one_ticket);
  const [refused, setRefused] = useState<{ key: string; clashes: PlacedClash[] } | null>(null);
  const [theirs, setTheirs] = useState<Visit | null>(null);
  const [saving, setSaving] = useState(false);
  /** The waitlist entry was booked or closed meanwhile. */
  const [taken, setTaken] = useState(false);
  /** Set from the first click until the answer: a series sent twice would book twice. */
  const sending = useRef(false);
  const savedToast = useSavedToast();

  useEffect(() => {
    if (slot.at === seen) return;
    setSeen(slot.at);
    setPerson(slot.staffId);
    setState((old) => ({
      ...old,
      date: slot.date,
      time: slot.time,
      lines: old.lines.map((line, index) => (index === 0 && slot.staffId && !line.saved?.started ? { ...line, staff: slot.staffId } : line)),
    }));
  }, [slot, seen]);

  // A number typed in full finds the card, as starting the visit will.
  const known = useClientByPhone(state.client.id ? '' : state.client.phone);
  const grouped = !!request.groupWith;
  const ticketMade = !!request.groupWith?.order_id;
  const ready = isReady(state) && state.lines.length > 0;
  const body = ready ? {
    ...requestOf(state, dayStart, timezone),
    ...(base ? { id: base.id } : {}),
  } : null;
  // Only what the check reads, so that typing a name or a note does not ask again.
  const read = body && {
    id: body.id, customer_id: body.customer_id, starts_at: body.starts_at, lines: body.lines,
  };
  const repeat = useBookingRepeat({ schedule, state, saved: base, fresh: !request.editing && !grouped, read });
  // Later visits that move along are not in the way.
  const checkBody = read && repeat.following ? { ...read, following: {} } : read;
  const key = JSON.stringify(checkBody);
  const check = useCheck(checkBody, timezone);
  const clashes = refused?.key === key ? refused.clashes : check.result?.clashes ?? [];
  const nobody = !!check.result?.lines.some((line) => line.nobody_free);
  const set = (change: Partial<FormState>) => setState((old) => ({ ...old, ...change }));
  const setLine = (line: FormLine) => set({ lines: state.lines.map((one) => (one.key === line.key ? line : one)) });

  function addService(id: string) {
    const product = choices.products.find((one) => one.id === id);
    if (product) set({ lines: [...state.lines, newLine(product.id, product.name, state.lines.at(-1)?.staff || person || 'any')] });
  }

  /** The wall time of a line with its own start. */
  const lineTime = (line: FormLine) => {
    const instant = instantOf(localOnDay(state.date, state.time, dayStart), timezone);
    return instant === null ? state.time : localOf(instant + line.offset * 60_000, timezone);
  };

  async function save(accept: Accept, addPerson = false, from = state, version = base?.version) {
    if (sending.current || repeat.unsettled) return;
    if (!from.lines.length) return void toast.error(t('serviceMissing'));
    sending.current = true;
    setSaving(true);
    const sent = {
      ...requestOf(from, dayStart, timezone),
      ...accept,
      ...(request.waitlist && !base ? { waitlist_id: request.waitlist.id } : {}),
      ...repeat.request,
      ...(request.groupWith && !base ? { group_with: request.groupWith.id, ...(ticketMade ? {} : { one_ticket: oneTicket }) } : {}),
    };
    try {
      const { data } = base
        ? await api.put(`/appointments/${base.id}`, { ...sent, version })
        : await api.post('/appointments', sent);
      savedToast(repeat, data.series);
      await reload();
      onSaved(data.appointment, addPerson);
    } catch (err) {
      const problem = problemOf(err);
      if (problem?.code === 'clash') setRefused({ key, clashes: problem.clashes });
      else if (problem?.code === 'stale') setTheirs(problem.current);
      else if (problem?.code === 'waitlist_taken') setTaken(true);
      else if (!repeat.series.refuse(err)) toast.error(failure(err));
      sending.current = false;
      setSaving(false);
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const button = (event.nativeEvent as SubmitEvent).submitter;
    void save({}, button?.getAttribute('value') === 'person');
  };
  const blocked = saving || nobody || taken || !!theirs || repeat.unsettled;

  return (
    <form onSubmit={submit} className="space-y-4">
      {grouped && <p className="text-sm font-medium">{t('withGroup', { name: request.groupWith!.customer_name })}</p>}
      {grouped && !base && !ticketMade && (
        <Segmented
          label={t('tickets')}
          value={oneTicket ? 'one' : 'separate'}
          onChange={(value) => setOneTicket(value === 'one')}
          options={[{ value: 'separate', label: t('separate') }, { value: 'one', label: t('oneTicket') }]}
        />
      )}
      {theirs && base && (
        <StaleNotice
          before={base}
          theirs={theirs}
          onKeep={() => {
            setState(keepMine(state, base, theirs, dayStart));
            setBase(theirs);
            setTheirs(null);
            setSaving(false);
          }}
          onUse={() => { setState(stateOf(theirs, dayStart)); setBase(theirs); setTheirs(null); setSaving(false); }}
        />
      )}

      <ClientFields client={state.client} record={check.result?.client_record ?? base?.client_record ?? null} onChange={(client) => set({ client })} />
      <ClientAlerts
        customerId={state.client.id ?? known}
        serviceIds={state.lines.filter((line) => !line.saved?.started).map((line) => line.service_id)}
        date={state.date}
      />

      <div className="grid grid-cols-2 gap-3">
        <Field label={t('date')} htmlFor="booking_date">
          <Input id="booking_date" type="date" value={state.date} onChange={(e) => set({ date: e.target.value })} required />
        </Field>
        <Field label={t('time')} htmlFor="booking_time" hint={state.time && state.time < dayStart ? t('afterMidnight') : undefined}>
          <Input id="booking_time" type="time" value={state.time} onChange={(e) => set({ time: e.target.value })} required />
        </Field>
      </div>
      {check.result?.in_past && <p role="status" className="text-xs text-muted-foreground">{t('inPast')}</p>}
      {!request.editing && !grouped && <RepeatPart repeat={repeat} />}

      <div className="space-y-2">
        <h3 className="text-sm font-medium">{tn('services')}</h3>
        {state.lines.length > 0 && (
          <ul className="space-y-2">
            {state.lines.map((line, index) => (
              <ServiceLine
                key={line.key}
                line={line}
                index={index}
                schedule={schedule}
                choices={choices}
                checked={check.result?.lines[index]}
                clashes={clashes.filter((clash) => clash.index === index)}
                at={line.start === 'at' ? lineTime(line) : state.time}
                onChange={setLine}
                onRemove={() => set({ lines: state.lines.filter((one) => one.key !== line.key) })}
              />
            ))}
          </ul>
        )}
        <Select aria-label={t('addService')} value="" onChange={(e) => addService(e.target.value)}>
          <option value="">{t('addService')}</option>
          {choices.products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
        </Select>
      </div>

      <Field label={t('notes')} htmlFor="booking_notes">
        <Textarea id="booking_notes" rows={2} maxLength={2000} value={state.notes} onChange={(e) => set({ notes: e.target.value })} />
      </Field>

      {check.error && <p role="status" className="text-sm font-medium text-destructive">{check.error}</p>}
      <ClashList clashes={clashes.filter((clash) => clash.index < 0 || clash.index >= state.lines.length)} />
      {!!check.result?.next_free.length && (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">{t('nextFree')}</p>
          <div className="flex flex-wrap gap-2">
            {check.result.next_free.map((local) => (
              <Button key={local} type="button" size="sm" variant="outline" onClick={() => set(dayOfLocal(local, dayStart))}>
                <bdi>{time(local)}</bdi>
              </Button>
            ))}
          </div>
        </div>
      )}

      {!base && !request.waitlist && (clashes.length > 0 || nobody) && (
        <Button type="button" variant="outline" onClick={() => onWaitlist(draftFrom(state))}>{td('add')}</Button>
      )}

      <LaterPart repeat={repeat} />

      {taken && <p role="alert" className="text-sm font-medium text-destructive">{td('taken')}</p>}
      {clashes.length > 0 && !theirs && !taken ? (
        <BookOver clashes={clashes} busy={saving || repeat.unsettled} onAccept={(accept) => void save(accept)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="lg" className="flex-1" disabled={blocked || (ready && check.waiting)}>
            {base ? tc('save') : t('book')}
          </Button>
          <Button type="submit" value="person" size="lg" variant="outline" disabled={blocked || (ready && check.waiting)}>
            {t('saveAndAdd')}
          </Button>
        </div>
      )}
    </form>
  );
}
