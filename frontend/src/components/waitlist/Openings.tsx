'use client';

/** The times that would do for one entry, by day; a chosen one is booked or offered. */
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { dayOfLocal } from '@shared/calendar';
import type { Opening, WaitlistEntry } from '@shared/daily-types';
import { useWallTime } from '@/components/appointments/status';
import { useSendMessage, type MessageText } from '@/components/messages/useMessageText';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import { useAuthStore } from '@/store/auth';

export function Openings({ entry, text, today, revision, dayStart, onBook, onEdit, onRecorded }: {
  entry: WaitlistEntry;
  text: MessageText | null;
  today: string;
  /** Changes whenever the list is read again, so that the times are too. */
  revision: unknown;
  dayStart: string;
  onBook: (at: { date: string; time: string }) => void;
  onEdit: () => void;
  onRecorded: () => void;
}) {
  const t = useTranslations('daily');
  const tc = useTranslations('common');
  const tcal = useTranslations('calendar');
  const ts = useTranslations('schedule');
  const apiError = useApiError();
  const { fullDate } = useFormat();
  const wall = useWallTime();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const send = useSendMessage();
  const [openings, setOpenings] = useState<Opening[] | null>(null);
  const [failed, setFailed] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [chosen, setChosen] = useState('');
  const phone = toE164(entry.customer_phone || '', country);

  useEffect(() => {
    let current = true;
    api.get<{ openings: Opening[] }>(`/waitlist/${entry.id}/openings`)
      .then(({ data }) => { if (current) { setOpenings(data.openings); setFailed(''); } })
      .catch((err) => { if (current) setFailed(apiError(err, tc('loadFailed'))); });
    return () => { current = false; };
  }, [entry.id, revision, attempt, apiError, tc]);

  const picked = openings?.find((opening) => opening.starts_at === chosen);
  const days = [...new Set(openings?.map((opening) => opening.business_date))];
  /** With no time chosen, the first day that will do. */
  const chooseTime = () => onBook({ date: entry.date_from > today ? entry.date_from : today, time: '' });

  function offer(opening: Opening) {
    void send(phone!, text!('waitlist', {
      client: entry.customer_name,
      date: fullDate(opening.local_start.slice(0, 10)),
      time: wall(opening.local_start),
      services: entry.services.map((service) => service.name).join(', '),
    }), { kind: 'waitlist', how: 'whatsapp', waitlist_id: entry.id, for_start: opening.starts_at }).then((done) => { if (done) onRecorded(); });
  }

  return (
    <div className="space-y-3 border-t border-border pt-3" aria-live="polite">
      {failed ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1 font-medium text-destructive">{failed}</p>
          <Button size="sm" variant="outline" onClick={() => { setFailed(''); setAttempt(attempt + 1); }}>{ts('retry')}</Button>
        </div>
      ) : !openings ? <div role="status" aria-label={tc('loading')}><Skeleton className="h-16" /></div> : !openings.length ? (
        <>
          <p>{t('noTimes')}</p>
          <Button size="sm" variant="outline" onClick={onEdit}>{tc('edit')}</Button>
        </>
      ) : days.map((day) => (
        <div key={day} className="space-y-1.5">
          <h4 className="text-xs text-muted-foreground">{fullDate(day)}</h4>
          <div className="flex flex-wrap gap-2">
            {openings.filter((opening) => opening.business_date === day).map((opening) => {
              const staff = [...new Set(opening.staff_names.filter(Boolean))].join(', ');
              return (
                <Button
                  key={opening.starts_at}
                  size="sm"
                  variant={opening === picked ? 'default' : 'outline'}
                  aria-pressed={opening === picked}
                  className="h-auto flex-col gap-0 py-1"
                  onClick={() => setChosen(opening.starts_at)}
                >
                  <bdi>{wall(opening.local_start)}</bdi>
                  {staff && <span className="text-xs font-normal">{staff}</span>}
                </Button>
              );
            })}
          </div>
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {picked && (
          <>
            <Button size="sm" onClick={() => onBook(dayOfLocal(picked.local_start, dayStart))}>{tcal('book')}</Button>
            {phone && <Button size="sm" variant="outline" disabled={!text} onClick={() => offer(picked)}>{t('offer')}</Button>}
          </>
        )}
        <Button size="sm" variant="ghost" onClick={chooseTime}>{t('chooseTime')}</Button>
      </div>
    </div>
  );
}
