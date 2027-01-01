'use client';

/** What happened to a visit, in plain sentences. Read when opened. */
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { CANCEL_REASONS, CLASH_SEVERITY, VISIT_STATUSES } from '@shared/scheduling-types';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';

interface Snapshot {
  status: string;
  starts_at: string;
  lines: { staff_name: string | null }[];
}

interface VisitEvent {
  id: string;
  at: string;
  type: string;
  reason: string | null;
  user_name: string | null;
  data: {
    before?: Snapshot | null;
    after?: Snapshot | null;
    note?: string | null;
    clashes?: { type: keyof typeof CLASH_SEVERITY }[];
    from_name?: string | null;
    to_name?: string | null;
  };
}

export function History({ visitId, version }: { visitId: string; version: number }) {
  const t = useTranslations('calendar');
  const tb = useTranslations('board');
  const tc = useTranslations('common');
  const ts = useTranslations('staff');
  const apiError = useApiError();
  const { dateTime } = useFormat();
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<VisitEvent[]>([]);
  const [failed, setFailed] = useState('');

  useEffect(() => {
    if (!open) return;
    let current = true;
    api.get(`/appointments/${visitId}/events`)
      .then(({ data }) => { if (current) { setEvents(data.events); setFailed(''); } })
      .catch((err) => { if (current) setFailed(apiError(err, tc('loadFailed'))); });
    return () => { current = false; };
  }, [open, visitId, version, apiError, tc]);

  function sentence(event: VisitEvent): string {
    const { data, type } = event;
    const name = event.user_name ?? t('history.system');
    if (data.from_name !== undefined) {
      return t('history.handedOver', { name, from: data.from_name ?? '—', to: data.to_name ?? ts('needsPerson') });
    }
    if (type === 'slip') return `${name} · ${tb('slipPrinted')}`;
    if (type === 'created') return t('history.created', { name });
    if (type === 'moved' && data.after) return t('history.moved', { name, time: dateTime(data.after.starts_at) });
    if (type === 'staff_changed' && data.after) {
      const staff = [...new Set(data.after.lines.map((line) => line.staff_name ?? ts('needsPerson')))].join(', ');
      return t('history.staff', { name, staff });
    }
    if (type === 'override' || type === 'book_anyway') {
      const what = [...new Set(data.clashes?.map((clash) => t(`clash.${clash.type}`)))].join(' ');
      return t('history.bookedOver', { name, what });
    }
    const status = VISIT_STATUSES.find((value) => value === data.after?.status);
    if (type === 'status' && status && data.before?.status !== status) return t('history.status', { name, status: t(`status.${status}`) });
    return t('history.changed', { name });
  }

  function reason(event: VisitEvent): string {
    const known = CANCEL_REASONS.find((value) => value === event.reason);
    if (event.reason === 'ticket_cancelled') return t('history.ticketCancelled');
    return [known ? t(`cancelReason.${known}`) : event.reason, event.data.note !== event.reason && event.data.note]
      .filter(Boolean).join(' · ');
  }

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="rounded font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">{t('history.title')}</summary>
      {failed && <p role="status" className="mt-2 text-destructive">{failed}</p>}
      <ol className="mt-2 space-y-2">
        {events.map((event) => (
          <li key={event.id}>
            <p>{sentence(event)}</p>
            <p className="text-xs text-muted-foreground"><bdi>{dateTime(event.at)}</bdi>{reason(event) && ` · ${reason(event)}`}</p>
          </li>
        ))}
      </ol>
    </details>
  );
}
