'use client';

/** The calendar: which view and date, and what is open beside it. */
import { CalendarDays, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { addDays, commandFor, dayOfLocal, localOf, weekDates } from '@shared/calendar';
import type { WaitlistEntry } from '@shared/daily-types';
import { BookingForm, type Request, type Slot } from '@/components/appointments/BookingForm';
import { KeysHelp } from '@/components/appointments/KeysHelp';
import { ListView, type Filters } from '@/components/appointments/ListView';
import { dayGrid, roomGrid, weekGrid, type ColourBy, type Grid, type Item } from '@/components/appointments/model';
import { PrintDialog } from '@/components/appointments/PrintDialog';
import { SidePanel } from '@/components/appointments/SidePanel';
import { isGone } from '@/components/appointments/status';
import { TimeGrid } from '@/components/appointments/TimeGrid';
import { Toolbar, type View } from '@/components/appointments/Toolbar';
import { useAct } from '@/components/appointments/useAct';
import { useCalendarData } from '@/components/appointments/useCalendarData';
import { useMoves } from '@/components/appointments/useMoves';
import { VisitPanel } from '@/components/appointments/VisitPanel';
import { WalkInForm } from '@/components/appointments/WalkInForm';
import { WeekCounts } from '@/components/appointments/WeekCounts';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { Notice } from '@/components/ui/notice';
import { Skeleton } from '@/components/ui/skeleton';
import type { WaitlistDraft } from '@/components/waitlist/booking';
import { useFreedTimes } from '@/components/waitlist/useFreedTimes';
import { WaitlistForm } from '@/components/waitlist/WaitlistForm';
import { WaitlistPanel } from '@/components/waitlist/WaitlistPanel';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import api from '@/lib/api';
import { formatDateForTenant } from '@/lib/countries';
import type { Visit } from '@/lib/types';
import { useAuthStore, useCan } from '@/store/auth';

const COLOURS_KEY = 'calendar-colours';
const QUARTER_MS = 15 * 60_000;

type Panel =
  | { kind: 'visit'; visit: Visit }
  | { kind: 'book'; request: Request; key: number }
  | { kind: 'walkIn' }
  | { kind: 'waitlist'; marked: string[] }
  | { kind: 'entry'; entry: WaitlistEntry | null; draft?: WaitlistDraft; key: number };

export default function AppointmentsPage() {
  const t = useTranslations('calendar');
  const ts = useTranslations('staff');
  const th = useTranslations('schedule');
  const tc = useTranslations('common');
  const td = useTranslations('daily');
  const { fullDate, date: shortDate, number } = useFormat();
  const user = useAuthStore((state) => state.user);
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const canManage = useCan('appointments.manage');

  const [view, setView] = useState<View>('day');
  /** Empty means the store's business day. */
  const [date, setDate] = useState('');
  const [today, setToday] = useState('');
  const [weekOf, setWeekOf] = useState('all');
  const [colourBy, setColourBy] = useState<ColourBy>('status');
  const [filters, setFilters] = useState<Filters>({ from: '', to: '', status: '', staff: '' });
  const [panel, setPanel] = useState<Panel | null>(null);
  const [slot, setSlot] = useState<Slot>({ date: '', time: '', staffId: null, at: 0 });
  const [dialog, setDialog] = useState<'print' | 'keys' | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const counter = useRef(0);

  const anchor = date || today;
  const week = anchor ? weekDates(anchor) : null;
  let [from, to] = [date, date];
  if (view === 'week' && week) [from, to] = [week[0], week[6]];
  if (view === 'list') {
    from = filters.from || anchor;
    to = filters.to || from;
  }
  const { data, choices, failed, live, reload, retry } = useCalendarData(from, to, tc('loadFailed'));
  useEffect(() => { if (data) setToday(data.today); }, [data]);

  useEffect(() => {
    const saved = localStorage.getItem(COLOURS_KEY);
    if (saved === 'staff' || saved === 'category') setColourBy(saved);
  }, []);

  // The board's walk-in button opens the form here.
  useEffect(() => {
    if (!canManage || !new URLSearchParams(window.location.search).has('walkin')) return;
    setPanel({ kind: 'walkIn' });
    window.history.replaceState(null, '', window.location.pathname);
  }, [canManage]);

  const waitlist = useLiveGet<{ entries: WaitlistEntry[]; today: string }>(canManage ? '/waitlist' : null);
  const waitingNow = waitlist.data?.entries.filter((entry) => entry.status === 'waiting' && !entry.passed);
  const freed = useFreedTimes(canManage);
  // Only those still waiting: one may have been booked since.
  const fitting = freed.ids.filter((id) => waitingNow?.some((entry) => entry.id === id));

  const act = useAct(reload);
  const move = useMoves(act, data?.schedule.timezone ?? 'UTC', freed.check);

  const person = canManage ? weekOf : user?.id ?? '';
  const needsPerson = ts('needsPerson');
  const userName = user?.name ?? '';
  const userId = user?.id ?? '';

  const grid = useMemo((): Grid | null => {
    if (!data || !choices || view === 'list' || (view === 'week' && person === 'all')) return null;
    const input = { visits: data.visits, schedule: data.schedule, choices, colourBy, canManage };
    if (view === 'rooms') return roomGrid(input, data.from);
    if (view === 'week') {
      const heading = (day: string) => formatDateForTenant(new Date(`${day}T12:00:00Z`), country, 'UTC', undefined, { weekday: 'short', day: 'numeric' });
      return weekGrid(input, weekDates(data.from), person, heading);
    }
    return dayGrid(input, data.from, needsPerson, canManage ? undefined : { id: userId, name: userName });
  }, [data, choices, view, person, colourBy, canManage, country, needsPerson, userId, userName]);

  const found = panel?.kind === 'visit' ? data?.visits.find((visit) => visit.id === panel.visit.id) : undefined;
  // Keeps showing the last known visit while another date is on screen.
  if (panel?.kind === 'visit' && found && found !== panel.visit) setPanel({ kind: 'visit', visit: found });
  const openVisit = panel?.kind === 'visit' ? found ?? panel.visit : null;
  const selected = openVisit?.lines[0]?.id ?? null;

  const shownDate = data?.from ?? anchor;
  const open = (visit: Visit) => setPanel({ kind: 'visit', visit });
  const openItem = (item: Item) => open(item.visit);
  const close = () => setPanel(null);

  function book(request: Request, at: { date: string; time: string; staffId?: string | null }) {
    setSlot({ date: at.date, time: at.time, staffId: at.staffId ?? null, at: Date.now() });
    setPanel({ kind: 'book', request, key: ++counter.current });
  }

  /** The next quarter hour today, else the opening time of that day. */
  function usualTime(day: string): string {
    if (!data) return '';
    if (day === data.today) return localOf(Math.ceil(Date.now() / QUARTER_MS) * QUARTER_MS, data.schedule.timezone).slice(11);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    return data.schedule.opening_hours.find((row) => row.weekday === weekday)?.opens ?? '09:00';
  }

  const newBooking = (day = shownDate) => book({}, { date: day, time: usualTime(day) });
  const showWaitlist = (marked: string[] = []) => setPanel({ kind: 'waitlist', marked });
  const editEntry = (entry: WaitlistEntry | null, draft?: WaitlistDraft) => setPanel({ kind: 'entry', entry, draft, key: ++counter.current });

  // The client card's Book button: opens a booking with that client chosen, once the day has loaded.
  const apiError = useApiError();
  const showVisit = (id: string) => {
    api.get(`/appointments/${encodeURIComponent(id)}`).then(({ data: { appointment } }) => showFound(appointment))
      .catch((err) => toast.error(apiError(err, tc('loadFailed'))));
  };

  // Reminders open a visit here.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('visit');
    if (!id || !canManage) return;
    window.history.replaceState(null, '', window.location.pathname);
    showVisit(id);
    // Runs once: the address no longer asks afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canManage]);

  const loaded = !!data && !!choices;
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('book');
    if (!id || !loaded || !canManage) return;
    window.history.replaceState(null, '', window.location.pathname);
    api.get(`/customers/${encodeURIComponent(id)}`).then(({ data: { customer } }) => {
      const client = { id: customer.id, name: customer.name, phone: customer.phone ?? '', notes: customer.notes ?? null };
      book({ client }, { date: data!.today, time: usualTime(data!.today) });
    }).catch((err) => toast.error(apiError(err, tc('loadFailed'))));
    // Runs once: the address no longer asks afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, canManage]);
  const bookAt = (visit: Visit) => dayOfLocal(visit.local_start, data!.schedule.business_day_start);

  function pickSlot(column: number, min: number) {
    const chosen = grid!.columns[column];
    const at = { ...dayOfLocal(chosen.scale.toLocal(min), data!.schedule.business_day_start), staffId: chosen.staffId };
    // A form for a new booking moves there and keeps what was typed.
    if (panel?.kind === 'book' && !panel.request.editing) setSlot({ date: at.date, time: at.time, staffId: at.staffId, at: Date.now() });
    else book({}, at);
  }

  function goTo(day: string) {
    setDate(day);
    setFilters((old) => ({ ...old, from: '', to: '' }));
  }

  function step(direction: -1 | 1) {
    if (!anchor) return;
    if (view === 'list') {
      const length = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
      setFilters((old) => ({ ...old, from: addDays(from, direction * length), to: addDays(to, direction * length) }));
    } else goTo(addDays(anchor, direction * (view === 'week' ? 7 : 1)));
  }

  function showFound(visit: Visit) {
    goTo(visit.business_date);
    if (view === 'list') setView('day');
    open(visit);
  }

  function chooseColours(value: ColourBy) {
    setColourBy(value);
    localStorage.setItem(COLOURS_KEY, value);
  }

  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keys.current = (event) => {
      if (event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      if (event.key === 'Escape') return panel ? close() : undefined;
      if ((event.target as HTMLElement).closest('input:not([type="radio"]):not([type="checkbox"]), textarea, select, [contenteditable="true"]')) return;
      const command = commandFor(event);
      if (!command || (!canManage && ['rooms', 'list', 'new', 'walkIn', 'search'].includes(command))) return;
      event.preventDefault();
      if (command === 'today') goTo('');
      else if (command === 'previous') step(-1);
      else if (command === 'next') step(1);
      else if (command === 'new') { if (data) newBooking(); }
      else if (command === 'walkIn') setPanel({ kind: 'walkIn' });
      else if (command === 'search') search.current?.focus();
      else if (command === 'help') setDialog('keys');
      else setView(command);
    };
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);

  const note = !data ? '' : data.from === data.to ? fullDate(data.from) : `${shortDate(data.from)} – ${shortDate(data.to)}`;
  const waiting = data && view === 'day'
    ? data.visits.filter((visit) => visit.business_date === data.from && !isGone(visit.visit_status) && visit.visit_status !== 'done'
      && visit.lines.some((line) => !line.starts_at))
    : [];
  const title = !panel ? '' : panel.kind === 'visit' ? openVisit!.customer_name : panel.kind === 'walkIn' ? t('walkIn')
    : panel.kind === 'waitlist' ? td('waitlist') : panel.kind === 'entry' ? td(panel.entry ? 'editEntry' : 'add')
    : panel.request.editing ? t('edit') : t('new');

  return (
    <div className="flex flex-col gap-4 lg:h-full">
      <Toolbar
        note={note}
        live={live}
        canManage={canManage}
        view={view}
        onView={setView}
        date={shownDate}
        isToday={!!data && (view === 'week' ? !!week?.includes(data.today) : shownDate === data.today)}
        onDate={goTo}
        onToday={() => goTo('')}
        onStep={step}
        colourBy={colourBy}
        onColourBy={chooseColours}
        weekOf={weekOf}
        onWeekOf={setWeekOf}
        schedule={data?.schedule ?? null}
        searchRef={search}
        onFound={showFound}
        onPrint={() => setDialog('print')}
        onKeys={() => setDialog('keys')}
        onWalkIn={() => setPanel({ kind: 'walkIn' })}
        onNew={() => { if (data) newBooking(); }}
        waiting={waitingNow?.length ?? null}
        onWaitlist={() => showWaitlist()}
      />

      {failed && (
        <Notice role="status">
          <span className="min-w-0 flex-1">{failed}</span>
          <Button size="sm" variant="outline" onClick={retry}>{th('retry')}</Button>
        </Notice>
      )}

      {fitting.length > 0 && (
        <Notice role="status">
          <span className="min-w-0 flex-1">{td('waitingForTime', { count: number(fitting.length) })}</span>
          <Button size="sm" variant="outline" onClick={() => showWaitlist(fitting)}>{td('show')}</Button>
          <IconButton icon={X} label={tc('close')} onClick={freed.dismiss} />
        </Notice>
      )}

      {waiting.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t('waiting')}</span>
          {waiting.map((visit) => (
            <Button key={visit.id} size="sm" variant="outline" onClick={() => open(visit)}>
              {visit.token !== null && <bdi>#{visit.token}</bdi>} {visit.customer_name}
            </Button>
          ))}
        </div>
      )}

      <div className="flex min-h-0 flex-1 gap-4">
        <div className="flex h-[70vh] min-h-0 min-w-0 flex-1 flex-col lg:h-auto">
          {!data || !choices ? (!failed && <Skeleton className="h-full rounded-2xl" />)
            : view === 'list' ? (
              <ListView
                visits={data.visits}
                schedule={data.schedule}
                filters={filters}
                from={from}
                to={to}
                loading={data.from !== from || data.to !== to}
                selected={openVisit?.id ?? null}
                onFilter={setFilters}
                onOpen={open}
              />
            ) : view === 'week' && person === 'all' ? (
              <WeekCounts dates={weekDates(data.from)} visits={data.visits} today={data.today} onDay={(day) => { goTo(day); setView('day'); }} />
            ) : !grid?.columns.length ? (
              <EmptyState icon={CalendarDays} text={view === 'rooms' ? t('noRooms') : th('noStaff')} className="h-full rounded-2xl border border-border bg-card" />
            ) : (
              <TimeGrid
                grid={grid}
                today={data.today}
                scrollKey={`${view}|${person}|${data.from}|${data.to}`}
                selected={selected}
                staffNames={view === 'rooms'}
                onOpen={openItem}
                onSlot={canManage ? pickSlot : undefined}
                onDrop={(drop) => move(grid, drop)}
              />
            )}
        </div>

        {panel && data && choices && (
          <SidePanel title={title} onClose={close}>
            {panel.kind === 'visit' && openVisit && (
              <VisitPanel
                key={openVisit.id}
                visit={openVisit}
                schedule={data.schedule}
                choices={choices}
                reload={reload}
                onEdit={() => book({ editing: openVisit }, bookAt(openVisit))}
                onBookAgain={() => book({ copy: openVisit }, { date: data.today, time: usualTime(data.today) })}
                onAddPerson={() => book({ groupWith: openVisit }, bookAt(openVisit))}
                onFreed={freed.check}
              />
            )}
            {panel.kind === 'book' && (
              <BookingForm
                key={panel.key}
                request={panel.request}
                slot={slot}
                schedule={data.schedule}
                choices={choices}
                reload={reload}
                onWaitlist={(draft) => editEntry(null, draft)}
                onSaved={(visit, addPerson) => {
                  if (panel.request.editing) freed.check(panel.request.editing, visit);
                  if (panel.request.waitlist) void waitlist.reload();
                  if (view !== 'list' && visit.business_date !== data.from) goTo(visit.business_date);
                  if (addPerson) book({ groupWith: visit }, dayOfLocal(visit.local_start, data.schedule.business_day_start));
                  else open(visit);
                }}
              />
            )}
            {panel.kind === 'waitlist' && (
              <WaitlistPanel
                entries={waitlist.data?.entries ?? null}
                today={waitlist.data?.today ?? ''}
                failed={waitlist.failed}
                reload={waitlist.reload}
                marked={panel.marked}
                dayStart={data.schedule.business_day_start}
                onBook={(entry, at) => {
                  goTo(at.date);
                  book({ waitlist: entry }, at);
                }}
                onEdit={editEntry}
                onShowVisit={showVisit}
              />
            )}
            {panel.kind === 'entry' && waitlist.data && (
              <WaitlistForm
                key={panel.key}
                entry={panel.entry}
                draft={panel.draft}
                today={waitlist.data.today}
                schedule={data.schedule}
                choices={choices}
                onSaved={() => { void waitlist.reload(); showWaitlist(); }}
              />
            )}
            {panel.kind === 'walkIn' && (
              <WalkInForm schedule={data.schedule} choices={choices} onSaved={async (visit) => { await reload(); goTo(''); open(visit); }} />
            )}
          </SidePanel>
        )}
      </div>

      {data && (
        <PrintDialog open={dialog === 'print'} onClose={() => setDialog(null)} date={data.from} visits={data.visits} schedule={data.schedule} />
      )}
      <KeysHelp open={dialog === 'keys'} onClose={() => setDialog(null)} canManage={canManage} />
      {act.dialog}
    </div>
  );
}
