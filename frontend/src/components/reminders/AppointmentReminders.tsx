'use client';

/** The visits of one day and who has been reminded (docs/design/daily-running.md 1.1). */
import { Bell, CalendarCheck, Check, Clock, EllipsisVertical, MessageCircle, PhoneOff, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { RemindersAnswer, ReminderRow, ReminderState } from '@shared/daily-types';
import { useFailure } from '@/components/appointments/api';
import { keepFocus, useMadeToday, useMessageNote, useMessageText, useSendMessage, type MessageText } from '@/components/messages/useMessageText';
import { Badge, type Tone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { DateInput } from '@/components/ui/date-input';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import { cn } from '@/lib/utils';
import { useAuthStore, useCan } from '@/store/auth';
import { LoadFailed } from './LoadFailed';

const STATES: Record<ReminderState, { tone: Tone; icon: LucideIcon }> = {
  to_remind: { tone: 'warning', icon: Bell },
  reminded: { tone: 'success', icon: Check },
  confirmed: { tone: 'accent', icon: CalendarCheck },
  no_phone: { tone: 'neutral', icon: PhoneOff },
  past: { tone: 'neutral', icon: Clock },
};

export function AppointmentReminders() {
  const t = useTranslations('daily');
  const tcal = useTranslations('calendar');
  const tn = useTranslations('nav');
  const tc = useTranslations('common');
  const td = useTranslations('dashboard');
  const { number, fullDate } = useFormat();
  /** Empty means the day the server opens on. */
  const [date, setDate] = useState('');
  /** What is in the date field while it is typed. */
  const [typed, setTyped] = useState<string | null>(null);
  const { data, last, failed, reload } = useLiveGet<RemindersAnswer>(date ? `/reminders?date=${date}` : '/reminders');
  const section = useRef<HTMLDivElement>(null);
  const text = useMessageText();

  const choose = (day: string) => { setTyped(null); setDate(day); };
  const shown = typed ?? (date || last?.date || '');

  async function changed() {
    await reload();
    keepFocus(section.current);
  }

  return (
    <div ref={section} tabIndex={-1} className="space-y-3 outline-none">
      <div className="flex flex-wrap items-center gap-2">
        {([['today', last?.today], ['tomorrow', last?.tomorrow]] as const).map(([word, day]) => (
          <Button key={word} variant={day && (date || last?.date) === day ? 'default' : 'outline'} aria-pressed={!!day && (date || last?.date) === day} disabled={!day} onClick={() => choose(day!)}>
            {word === 'today' ? tcal('today') : t('tomorrow')}
          </Button>
        ))}
        <DateInput
          aria-label={tcal('date')}
          pickerLabel={td('openDatePicker')}
          value={shown}
          onChange={(e) => {
            setTyped(e.target.value);
            if (e.target.value >= '2000-01-01') setDate(e.target.value);
          }}
          onBlur={() => setTyped(null)}
        />
      </div>
      <p className="min-h-5 text-sm text-muted-foreground" aria-live="polite">
        {data && <>{fullDate(data.date)} · <span className="font-medium text-foreground">{t('toRemind', { count: number(data.to_remind) })}</span></>}
      </p>
      {failed && <LoadFailed onRetry={() => void reload()} />}
      {(data || !failed) && (
        <DataTable
          columns={[{ label: tcal('time') }, { label: tcal('client') }, { label: tn('services') }, { label: tn('staff') }, { label: tc('status') }, { label: '' }]}
          loading={!data}
          empty={!data?.rows.length}
          icon={Bell}
          emptyText={tcal('empty')}
        >
          {data?.rows.map((row) => <Row key={row.appointment_id} row={row} text={text} changed={changed} />)}
        </DataTable>
      )}
    </div>
  );
}

function Row({ row, text, changed }: { row: ReminderRow; text: MessageText | null; changed: () => Promise<void> }) {
  const t = useTranslations('daily');
  const tcal = useTranslations('calendar');
  const tc = useTranslations('common');
  const tb = useTranslations('board');
  const failure = useFailure();
  const { time, fullDate, number } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const canCalendar = useCan('appointments.use');
  const send = useSendMessage();
  const note = useMessageNote();
  const madeToday = useMadeToday();
  const [busy, setBusy] = useState(false);

  const phone = toE164(row.customer_phone || '', country);
  const { tone, icon: StateIcon } = STATES[row.state];
  const label = row.state === 'confirmed' ? tcal('status.confirmed') : t(`state.${row.state}`);
  const message = row.message;
  const canMessage = !!phone && (row.state === 'to_remind' || row.state === 'reminded');

  async function run(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (err) {
      toast.error(failure(err));
    }
    await changed();
    setBusy(false);
  }

  const remind = () => void run(() => send(phone!, text!('reminder', {
    client: row.customer_name,
    date: fullDate(row.local_start.slice(0, 10)),
    time: time(row.starts_at),
    services: row.services.join(', '),
  }), { kind: 'reminder', how: 'whatsapp', appointment_id: row.appointment_id }));

  return (
    <tr aria-busy={busy} className={cn(busy && 'opacity-60')}>
      <td className="whitespace-nowrap font-medium tabular-nums"><bdi>{time(row.starts_at)}</bdi></td>
      <td className="min-w-40">
        <div className="font-medium">{row.customer_name}</div>
        <div className="text-xs text-muted-foreground">
          {row.customer_phone ? <bdi dir="ltr">{row.customer_phone}</bdi> : t('noPhone')}
        </div>
        {row.no_shows > 0 && <div className="text-xs font-medium">{t('missedBefore', { count: number(row.no_shows) })}</div>}
      </td>
      <td className="min-w-32">{row.services.join(', ')}</td>
      <td>{row.staff_names.join(', ')}</td>
      <td className="min-w-36">
        <Badge tone={tone}><StateIcon aria-hidden="true" className="size-3" /> {label}</Badge>
        {message && <div className="mt-0.5 text-xs text-muted-foreground">{note(message)}</div>}
      </td>
      <td>
        <div className="flex items-center justify-end gap-2">
          {canMessage && (
            <Button size="sm" variant={row.state === 'reminded' ? 'outline' : 'default'} disabled={!text} onClick={remind}>
              <MessageCircle aria-hidden="true" className="size-4" /> {row.state === 'reminded' ? t('messageAgain') : t('message')}
            </Button>
          )}
          <Menu>
            <MenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label={tb('actionsFor', { name: row.customer_name })}>
                <EllipsisVertical aria-hidden="true" className="size-4" />
              </Button>
            </MenuTrigger>
            <MenuContent align="end">
              {(row.state === 'to_remind' || row.state === 'no_phone') && (
                <MenuItem onSelect={() => void run(() => api.post('/reminders/messages', { kind: 'reminder', how: 'other', appointment_id: row.appointment_id }))}>
                  {t('markReminded')}
                </MenuItem>
              )}
              {message && madeToday(message) && (
                <MenuItem onSelect={() => void run(() => api.delete(`/reminders/messages/${message.id}`))}>{tcal('undo')}</MenuItem>
              )}
              {row.status === 'booked' && (
                <MenuItem onSelect={() => void run(async () => {
                  await api.patch(`/appointments/${row.appointment_id}/status`, { status: 'confirmed', version: row.version });
                  toast.success(tc('saved'));
                })}>
                  {t('confirmedByClient')}
                </MenuItem>
              )}
              {canCalendar && (
                <MenuItem asChild><Link href={`/appointments?visit=${row.appointment_id}`}>{t('openInCalendar')}</Link></MenuItem>
              )}
            </MenuContent>
          </Menu>
        </div>
      </td>
    </tr>
  );
}
