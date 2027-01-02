'use client';

/** The signed-in person's own work, made for their phone (docs/design/stock-reports-phones.md 3). */
import { CalendarDays, ChevronLeft, ChevronRight, HandCoins } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { addDays } from '@shared/calendar';
import { useAct } from '@/components/appointments/useAct';
import { dayRows, nextStep, type Step } from '@/components/my-day/day';
import { MyVisitCard } from '@/components/my-day/MyVisitCard';
import { PhoneHeader } from '@/components/my-day/PhoneHeader';
import { useMyDay, type MyVisit } from '@/components/my-day/useMyDay';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Notice } from '@/components/ui/notice';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { canOpen } from '@/lib/navigation';
import { useAuthStore } from '@/store/auth';

const AWAY = { break: 'break', leave: 'leave', blocked: 'blocked', closed: 'closedDay' } as const;

export default function MyDayPage() {
  const t = useTranslations('myday');
  const tc = useTranslations('common');
  const tca = useTranslations('calendar');
  const ts = useTranslations('schedule');
  const tp = useTranslations('pay');
  const { fullDate, time, number } = useFormat();
  const user = useAuthStore((state) => state.user);
  /** Empty for today, so that the page moves on to the new day by itself. */
  const [day, setDay] = useState('');
  const { data, failed, reload } = useMyDay(day);
  const act = useAct(reload);
  const title = useRef<HTMLHeadingElement>(null);

  // Another day is never shown as the one asked for. What was read of this one stays after a failure.
  const shown = data?.asked === day ? data : null;
  const rows = shown && user ? dayRows(shown, user.id) : [];
  const visits = rows.flatMap((row) => (row.kind === 'visit' ? [row.visit] : []));
  const step = (visit: MyVisit) => nextStep(visit, shown!.date, shown!.today);
  const serving = visits.find((visit) => step(visit)?.kind === 'done');
  // A booked client who never came must not stay on top all day: whoever is here, then whoever is still due.
  const top = shown && shown.date === shown.today
    ? serving
      ?? visits.find((visit) => step(visit)?.kind === 'start')
      ?? visits.find((visit) => step(visit) && Date.parse(visit.ends_at) > Date.now())
      ?? visits.find((visit) => step(visit))
    : undefined;

  const go = (days: number) => {
    // From the day asked for while it is on its way, so that two taps go two days.
    const next = addDays(shown?.date ?? (day || data!.today), days);
    setDay(next === data!.today ? '' : next);
  };

  function send(visit: MyVisit, action: Step) {
    const path = `/appointments/${visit.id}`;
    void act.run(
      (extra) => (action.kind === 'arrived'
        ? api.patch(`${path}/status`, { status: 'arrived', version: visit.version, ...extra })
        : api.post(`${path}/lines/${action.line.id}/${action.kind}`, action.kind === 'start' ? extra : {})),
      // The button is gone or says something else; the day's heading is next to what comes up.
      () => title.current?.focus(),
    );
  }

  const card = (visit: MyVisit, large?: boolean) => (
    <MyVisitCard
      key={visit.id}
      visit={visit}
      large={large}
      label={large ? t(serving === visit ? 'now' : 'upNext') : undefined}
      step={step(visit)}
      busy={act.busy || act.pending}
      onStep={(action) => send(visit, action)}
    />
  );

  return (
    <div className="mx-auto max-w-xl space-y-3">
      <PhoneHeader />
      <div className="flex items-center gap-2">
        <Button variant="outline" size="icon" className="size-11" disabled={!data} aria-label={tca('previous')} onClick={() => go(-1)}>
          <ChevronLeft aria-hidden="true" className="size-5 rtl:-scale-x-100" />
        </Button>
        <h1 ref={title} tabIndex={-1} className="min-w-0 flex-1 text-center text-lg font-semibold outline-none">
          <span className="block text-sm font-medium text-muted-foreground max-md:sr-only">{t('title')}</span>
          {shown ? fullDate(shown.date) : day ? fullDate(day) : tc('loading')}
        </h1>
        <Button variant="outline" size="icon" className="size-11" disabled={!data} aria-label={tca('next')} onClick={() => go(1)}>
          <ChevronRight aria-hidden="true" className="size-5 rtl:-scale-x-100" />
        </Button>
      </div>
      {day !== '' && <Button variant="secondary" className="h-11 w-full text-base" onClick={() => setDay('')}>{tca('today')}</Button>}

      {failed && (
        <Notice role="status">
          {/* With nothing read yet there is no last list to speak of. */}
          <span className="min-w-0 flex-1">{!shown && failed === t('offline') ? tc('loadFailed') : failed}</span>
          <Button variant="outline" className="h-11" onClick={() => void reload()}>{ts('retry')}</Button>
        </Notice>
      )}

      {!shown ? !failed && (
        <div role="status" aria-label={tc('loading')} className="space-y-3">
          <Skeleton className="h-48 rounded-2xl" />
          <Skeleton className="h-24 rounded-2xl" />
        </div>
      ) : (
        <>
          {top && card(top, true)}
          {!visits.length && <EmptyState icon={CalendarDays} text={t('empty')} />}
          <ul className="space-y-2">
            {rows.map((row) => {
              if (row.kind === 'visit') return row.visit === top ? null : <li key={row.visit.id}>{card(row.visit)}</li>;
              const minutes = number(Math.round((row.end - row.start) / 60_000));
              return (
                <li key={`${row.kind}-${row.start}-${row.end}`} className="flex flex-wrap items-center gap-x-2 rounded-xl border border-dashed border-border px-3 py-1.5 text-base text-muted-foreground">
                  <bdi className="tabular-nums">{time(row.start)} – {time(row.end)}</bdi>
                  <span>{row.kind === 'free' ? `${t('free')} · ${tc('minutes', { count: minutes })}` : ts(AWAY[row.kind])}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {canOpen('/pay', user?.permissions ?? []) && (
        <Link href="/pay" className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card text-base font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <HandCoins aria-hidden="true" className="size-4" /> {tp('mine')}
        </Link>
      )}
      {act.dialog}
    </div>
  );
}
