'use client';

/** Who waits for a time, oldest first; those a freed time fits come before the others. */
import { MessageCircle, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { WaitlistEntry } from '@shared/daily-types';
import { useFailure } from '@/components/appointments/api';
import { useWallTime } from '@/components/appointments/status';
import { keepFocus, useMessageText, useSendMessage, type MessageText } from '@/components/messages/useMessageText';
import { LoadFailed } from '@/components/reminders/LoadFailed';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import { useAuthStore } from '@/store/auth';
import { Openings } from './Openings';

export function WaitlistPanel({ entries, today, failed, reload, marked, dayStart, onBook, onEdit, onShowVisit }: {
  /** Null while loading. */
  entries: WaitlistEntry[] | null;
  today: string;
  failed: boolean;
  reload: () => Promise<void>;
  /** Entries that a freed time fits. */
  marked: string[];
  dayStart: string;
  onBook: (entry: WaitlistEntry, at: { date: string; time: string }) => void;
  /** Null adds a new one. */
  onEdit: (entry: WaitlistEntry | null) => void;
  onShowVisit: (visitId: string) => void;
}) {
  const t = useTranslations('daily');
  const tc = useTranslations('common');
  const top = useRef<HTMLDivElement>(null);
  const text = useMessageText();
  /** The entry whose times are shown. */
  const [open, setOpen] = useState('');

  if (!entries) return failed ? <LoadFailed onRetry={() => void reload()} /> : <div role="status" aria-label={tc('loading')}><Skeleton className="h-40" /></div>;

  async function changed() {
    await reload();
    keepFocus(top.current);
  }

  const card = (entry: WaitlistEntry) => (
    <li key={entry.id}>
      <Entry
        entry={entry}
        text={text}
        today={today}
        revision={entries}
        fits={marked.includes(entry.id)}
        open={open === entry.id}
        dayStart={dayStart}
        onOpen={() => setOpen(open === entry.id ? '' : entry.id)}
        onBook={(at) => onBook(entry, at)}
        onEdit={() => onEdit(entry)}
        onShowVisit={onShowVisit}
        changed={changed}
      />
    </li>
  );
  const waiting = entries.filter((entry) => entry.status === 'waiting' && !entry.passed)
    .sort((a, b) => Number(marked.includes(b.id)) - Number(marked.includes(a.id)));
  const passed = entries.filter((entry) => entry.passed);
  const done = entries.filter((entry) => entry.status !== 'waiting');

  return (
    <div ref={top} tabIndex={-1} className="space-y-4 text-sm outline-none">
      {failed && <LoadFailed onRetry={() => void reload()} />}
      <Button variant="outline" onClick={() => onEdit(null)}><Plus aria-hidden="true" className="size-4" /> {t('add')}</Button>
      {waiting.length ? <ul className="space-y-2">{waiting.map(card)}</ul> : <p className="text-muted-foreground">{t('nobodyWaiting')}</p>}
      {passed.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-medium">{t('datePassed')}</h3>
          <ul className="space-y-2">{passed.map(card)}</ul>
        </section>
      )}
      {done.length > 0 && (
        <details>
          <summary className="rounded font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">{t('recentlyDone')}</summary>
          <ul className="mt-2 space-y-2">{done.map(card)}</ul>
        </details>
      )}
    </div>
  );
}

function Entry({ entry, text, today, revision, fits, open, dayStart, onOpen, onBook, onEdit, onShowVisit, changed }: {
  entry: WaitlistEntry;
  text: MessageText | null;
  today: string;
  revision: unknown;
  fits: boolean;
  open: boolean;
  dayStart: string;
  onOpen: () => void;
  onBook: (at: { date: string; time: string }) => void;
  onEdit: () => void;
  onShowVisit: (visitId: string) => void;
  changed: () => Promise<void>;
}) {
  const t = useTranslations('daily');
  const tc = useTranslations('common');
  const tcal = useTranslations('calendar');
  const failure = useFailure();
  const { date, dateTime } = useFormat();
  const wall = useWallTime();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const send = useSendMessage();
  const [busy, setBusy] = useState(false);
  const phone = toE164(entry.customer_phone || '', country);
  const services = entry.services.map((service) => service.name).join(', ');
  const waiting = entry.status === 'waiting';

  async function setStatus(action: 'close' | 'reopen') {
    setBusy(true);
    try {
      await api.post(`/waitlist/${entry.id}/${action}`, { version: entry.version });
    } catch (err) {
      toast.error(failure(err));
    }
    await changed();
    setBusy(false);
  }

  const ask = () => void send(phone!, text!('waitlistAsk', { client: entry.customer_name, services }),
    { kind: 'waitlist', how: 'whatsapp', waitlist_id: entry.id, for_start: null }).then((done) => { if (done) void changed(); });

  return (
    <article className="space-y-2 rounded-xl border border-border p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="break-words font-semibold">{entry.customer_name}</h4>
          {entry.customer_phone && <bdi dir="ltr" className="text-xs text-muted-foreground">{entry.customer_phone}</bdi>}
        </div>
        {fits && waiting && <Badge tone="warning">{t('fits')}</Badge>}
        {!waiting && <Badge>{entry.status === 'booked' ? tcal('status.booked') : t('closed')}</Badge>}
      </div>
      <div>
        <p>{services}</p>
        <p className="text-muted-foreground">
          {entry.staff_name ?? t('anyone')}
          {' · '}
          <bdi>{entry.date_from === entry.date_to ? date(entry.date_from) : `${date(entry.date_from)} – ${date(entry.date_to)}`}</bdi>
          {entry.time_from && <> · <bdi>{wall(entry.time_from)} – {wall(entry.time_to!)}</bdi></>}
        </p>
        {entry.services.some((service) => !service.available) && <p className="text-xs font-medium">{t('serviceGone')}</p>}
      </div>
      {entry.note && <p className="whitespace-pre-wrap rounded-lg bg-secondary px-2.5 py-1.5">{entry.note}</p>}
      {entry.message && (
        <p className="text-xs text-muted-foreground">
          {entry.message.for_start
            ? t('offeredFor', { when: dateTime(entry.message.for_start), at: dateTime(entry.message.at) })
            : t('openedAt', { at: dateTime(entry.message.at) })}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {waiting && !entry.passed && <Button size="sm" aria-expanded={open} onClick={onOpen}>{t('findTime')}</Button>}
        {waiting && phone && (
          <Button size="sm" variant="outline" disabled={!text} onClick={ask}>
            <MessageCircle aria-hidden="true" className="size-4" /> {t('message')}
          </Button>
        )}
        {waiting && <Button size="sm" variant="outline" onClick={onEdit}>{tc('edit')}</Button>}
        {waiting && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void setStatus('close')}>{tc('close')}</Button>}
        {entry.appointment_id && (
          <Button size="sm" variant="outline" onClick={() => onShowVisit(entry.appointment_id!)}>{t('openVisit')}</Button>
        )}
        {entry.can_reopen && <Button size="sm" variant="outline" disabled={busy} onClick={() => void setStatus('reopen')}>{tcal('action.reopen')}</Button>}
      </div>

      {open && waiting && !entry.passed && (
        <Openings
          entry={entry}
          text={text}
          today={today}
          revision={revision}
          dayStart={dayStart}
          onBook={onBook}
          onEdit={onEdit}
          onRecorded={() => void changed()}
        />
      )}
    </article>
  );
}
