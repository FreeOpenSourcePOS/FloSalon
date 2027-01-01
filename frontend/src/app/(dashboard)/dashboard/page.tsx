'use client';

import type { MoneyFigures } from '@shared/prepaid-types';
import { Banknote, CalendarDays, ChartColumn, ClipboardList, CreditCard, HandCoins, ReceiptText, RefreshCw, Scissors, UserPlus, UsersRound, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import type { Order, Visit } from '@/lib/types';
import { isGone, stageKey, STATUS_TONES as APPOINTMENT_TONES } from '@/components/appointments/status';
import { RankedList } from '@/components/dashboard/RankedList';
import { Register } from '@/components/dashboard/Register';
import { SalesChart, type DaySales } from '@/components/dashboard/SalesChart';
import { StatTile } from '@/components/dashboard/StatTile';
import { HeldForClients } from '@/components/prepaid/HeldForClients';
import { useMethodName } from '@/components/tickets/useMethodName';
import { REFUND_LABELS, TICKET_TONES } from '@/components/tickets/status';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { DateInput } from '@/components/ui/date-input';
import { EmptyState } from '@/components/ui/empty-state';
import { LiveNote } from '@/components/ui/live-note';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';

interface Summary {
  start_date: string;
  end_date: string;
  orders: { count: number };
  bills: { count: number; collected: number; refunded: number };
  customers: { new: number };
  topPaymentMethods: { method: string; count: number; total: number }[];
  /** Left out while nothing prepaid exists. */
  advance?: MoneyFigures;
}
interface TopService { product_name: string; quantity: number; revenue: number }
interface StaffPerf { id: string; name: string; services_performed: number; total_sales: number }

/** Everything for one period, so the screen never mixes two. */
interface Report {
  key: string;
  summary: Summary;
  services: TopService[];
  staff: StaffPerf[];
  days: DaySales[];
  lastWeek: Summary | null;
}
/** What is happening now, whatever period is chosen. */
interface Current { inService: number; tickets: Order[]; appointments: Visit[] }

type Mode = 'day' | 'month' | 'range';

const LIST = 6;
const MAX_RANGE_DAYS = 366;
const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const lastOfMonth = (month: string) => {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
};
const isDate = (value: string) => value >= '2000-01-01';
const average = (summary: Summary) => (summary.bills.count ? summary.bills.collected / summary.bills.count : 0);

export default function DashboardPage() {
  const t = useTranslations('dashboard');
  const tickets = useTranslations('orders');
  const tp = useTranslations('products');
  const tpre = useTranslations('prepaid');
  const tr = useTranslations('receipt');
  const ts = useTranslations('support');
  const { money, number, fullDate, date: shortDate } = useFormat();
  // The store's business day, known after the first answer.
  const [today, setToday] = useState('');
  const [mode, setMode] = useState<Mode>('day');
  const [day, setDay] = useState('');
  const [month, setMonth] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const [report, setReport] = useState<Report | null>(null);
  const [current, setCurrent] = useState<Current | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Counts live updates, each of which fetches the figures again.
  const [updates, setUpdates] = useState(0);
  const live = useLive(['visits', 'tickets', 'staff'], () => setUpdates((count) => count + 1));
  // An accountant reads figures, not tickets or appointments.
  const seesTickets = useCan('orders.use');
  const seesAppointments = useCan('appointments.use');

  let [from, to] = [day, day];
  if (mode === 'month') [from, to] = [`${month}-01`, lastOfMonth(month)];
  if (mode === 'range') [from, to] = [range.from, range.to];
  if (today && to > today) to = today;
  const key = `${mode}|${from}|${to}`;

  useEffect(() => {
    let current = true;
    const get = (path: string, params: object) => api.get(`/reports/${path}`, { params }).then((res) => res.data);
    const load = async () => {
      // Before the first answer there are no dates, and the API takes today.
      const params = from ? { start_date: from, end_date: to } : {};
      const [{ summary, today: now }, { topServices }, { performance }, sales] = await Promise.all([
        get('summary', params),
        get('top-services', params),
        get('staff-performance', params),
        mode === 'day' ? null : get('sales', params),
      ]);
      const lastWeek = mode === 'day' ? (await get('summary', {
        date: shiftDate(summary.start_date, -7),
        // Today is not over, so it is compared with last week up to the same time.
        ...(summary.start_date === now ? { so_far: 1 } : {}),
      })).summary : null;
      if (!current) return;
      if (!from) {
        setToday(now);
        setDay(now);
        setMonth(now.slice(0, 7));
        setRange({ from: shiftDate(now, -6), to: now });
      }
      setReport({ key: `${mode}|${summary.start_date}|${summary.end_date}`, summary, services: topServices, staff: performance, days: sales?.dailySales ?? [], lastWeek });
    };
    load().catch(() => {
      if (!current) return;
      setFailed(true);
      toast.error(t('loadFailed'), { id: 'dashboard' });
    });
    return () => { current = false; };
  }, [mode, from, to, attempt, updates, t]);

  useEffect(() => {
    Promise.all([
      api.get('/reports/daily-stats'),
      seesTickets ? api.get('/orders', { params: { per_page: LIST, today: 1 } }) : null,
      seesAppointments ? api.get('/appointments') : null,
    ]).then(([stats, orders, appointments]) => setCurrent({
      inService: stats.data.runningOrders,
      tickets: orders?.data.orders ?? [],
      appointments: appointments?.data.appointments ?? [],
    })).catch(() => {
      setFailed(true);
      toast.error(t('loadFailed'), { id: 'dashboard' });
    });
  }, [attempt, updates, seesTickets, seesAppointments, t]);

  const shown = report?.key === key ? report : null;
  const isToday = mode === 'day' && day === today;
  const summary = shown?.summary;
  // A percentage of or from a figure below zero says nothing.
  const compare = (value: (of: Summary) => number) => {
    if (!shown?.lastWeek) return undefined;
    const [now, before] = [value(shown.summary), value(shown.lastWeek)];
    return now < 0 || before < 0 ? undefined : { now, before };
  };

  function changeRange(next: { from: string; to: string }, moved: 'from' | 'to') {
    if (!isDate(next.from) || !isDate(next.to)) return;
    // The other end follows when the range would be upside down or too long.
    if (moved === 'from') {
      const latest = shiftDate(next.from, MAX_RANGE_DAYS - 1);
      setRange({ from: next.from, to: next.to < next.from ? next.from : next.to > latest ? latest : next.to });
    } else {
      const earliest = shiftDate(next.to, 1 - MAX_RANGE_DAYS);
      setRange({ from: next.from > next.to ? next.to : next.from < earliest ? earliest : next.from, to: next.to });
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="me-auto">
          <h1 className="text-2xl font-bold tracking-tight">{t('title')}</h1>
          <p className="min-h-5 text-sm text-muted-foreground" aria-live="polite">
            {summary && (mode === 'day'
              ? <bdi>{fullDate(summary.start_date)}</bdi>
              : <><bdi>{shortDate(summary.start_date)}</bdi> – <bdi>{shortDate(summary.end_date)}</bdi></>)}
          </p>
        </div>
        <LiveNote live={live} />
        {failed && (
          <Button variant="outline" onClick={() => { setFailed(false); setAttempt(attempt + 1); }}><RefreshCw className="size-4" /> {ts('retry')}</Button>
        )}
        {today && mode === 'day' && (
          <DateInput key="day" value={day} max={today} onChange={(e) => { if (isDate(e.target.value) && e.target.value <= today) setDay(e.target.value); }} aria-label={t('selectDate')} pickerLabel={t('openDatePicker')} />
        )}
        {today && mode === 'month' && (
          <DateInput key="month" type="month" value={month} max={today.slice(0, 7)} onChange={(e) => { if (isDate(`${e.target.value}-01`) && e.target.value <= today.slice(0, 7)) setMonth(e.target.value); }} aria-label={t('selectMonth')} pickerLabel={t('openMonthPicker')} className="w-44" />
        )}
        {today && mode === 'range' && (
          <div className="flex items-center gap-2">
            <DateInput value={range.from} max={today} onChange={(e) => { if (e.target.value <= today) changeRange({ ...range, from: e.target.value }, 'from'); }} aria-label={t('periodStart')} pickerLabel={t('openDatePicker')} />
            <span aria-hidden="true" className="text-muted-foreground">–</span>
            <DateInput value={range.to} max={today} onChange={(e) => { if (e.target.value <= today) changeRange({ ...range, to: e.target.value }, 'to'); }} aria-label={t('periodEnd')} pickerLabel={t('openDatePicker')} />
          </div>
        )}
        {today && (
          <Segmented<Mode>
            label={t('period')}
            value={mode}
            onChange={setMode}
            options={[{ value: 'day', label: t('day') }, { value: 'month', label: t('month') }, { value: 'range', label: t('range') }]}
          />
        )}
      </div>

      <div className={`grid gap-4 sm:grid-cols-2 ${summary?.advance ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`}>
        <StatTile
          icon={Banknote} color="emerald" label={summary?.advance ? tpre('received') : isToday ? t('salesToday') : t('sales')}
          value={summary ? money(summary.bills.collected) : null} change={compare((s) => s.bills.collected)}
          note={[summary?.advance && tpre('receivedHint'), summary?.bills.refunded && t('refunds', { amount: money(summary.bills.refunded) })].filter(Boolean).join(' ') || undefined}
        />
        {summary?.advance && (
          <StatTile icon={HandCoins} color="emerald" label={tr('dayEarned')} value={money(summary.advance.earned)} change={compare((s) => s.advance?.earned ?? s.bills.collected)} note={tpre('earnedHint')} />
        )}
        <StatTile icon={ClipboardList} color="blue" label={isToday ? t('tickets') : tickets('title')} value={summary ? number(summary.orders.count) : null} change={compare((s) => s.orders.count)} note={isToday && current ? `${t('inService')}: ${number(current.inService)}` : undefined} />
        <StatTile icon={ReceiptText} color="amber" label={t('averageTicket')} value={summary ? money(average(summary)) : null} change={compare(average)} />
        <StatTile icon={UserPlus} color="violet" label={t('newCustomers')} value={summary ? number(summary.customers.new) : null} change={compare((s) => s.customers.new)} />
      </div>

      {mode !== 'day' && (
        <Section icon={ChartColumn} color="accent" title={t('sales')}>
          {!shown ? <Skeleton className="m-5 h-52" />
            : shown.days.some((entry) => entry.sales !== 0) ? <SalesChart days={shown.days} label={t('sales')} />
              : <EmptyState icon={ChartColumn} text={t('noData')} className="min-h-52" />}
        </Section>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        {isToday && seesAppointments && <Appointments list={current?.appointments ?? null} />}
        {isToday && seesTickets && <Tickets list={current?.tickets ?? null} />}
        <Section icon={Scissors} color="accent" title={isToday ? t('topServices') : tp('title')}>
          <Rows ready={!!shown} empty={!shown?.services.length} icon={Scissors} text={isToday ? t('noSales') : t('noData')}>
            <RankedList rows={(shown?.services ?? []).slice(0, LIST).map((s) => ({ key: s.product_name, name: s.product_name, note: `× ${number(s.quantity)}`, amount: s.revenue, value: money(s.revenue) }))} />
          </Rows>
        </Section>
        <Section icon={UsersRound} color="violet" title={isToday ? t('staffPerformance') : t('topStaff')}>
          <Rows ready={!!shown} empty={!shown?.staff.length} icon={UsersRound} text={t('noStylists')}>
            <RankedList rows={(shown?.staff ?? []).slice(0, LIST).map((s) => ({ key: s.id, lead: <Avatar name={s.name} className="size-9 text-xs" />, name: s.name, note: `× ${number(s.services_performed)}`, amount: s.total_sales, value: money(s.total_sales) }))} />
          </Rows>
        </Section>
        <PaymentMethods list={shown ? shown.summary.topPaymentMethods : null} />
        <Register from={summary?.start_date} to={summary?.end_date} updates={updates + attempt} />
        {summary?.advance && <HeldForClients updates={updates + attempt} />}
      </div>
    </div>
  );
}

/** Loading, nothing to show, or the content. */
function Rows({ ready, empty, icon, text, children }: { ready: boolean; empty: boolean; icon: LucideIcon; text: string; children: React.ReactNode }) {
  if (!ready) return <div className="space-y-3 p-5">{[0, 1, 2].map((row) => <Skeleton key={row} className="h-9" />)}</div>;
  if (empty) return <EmptyState icon={icon} text={text} className="min-h-44" />;
  return children;
}

function ViewAll({ href }: { href: string }) {
  const t = useTranslations('dashboard');
  return <Link href={href} className="shrink-0 rounded text-sm font-medium text-accent-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">{t('viewAll')}</Link>;
}

function PaymentMethods({ list }: { list: Summary['topPaymentMethods'] | null }) {
  const t = useTranslations('dashboard');
  const methodName = useMethodName();
  const { money, number } = useFormat();
  return (
    <Section icon={CreditCard} color="emerald" title={t('paymentMethods')} className="lg:col-span-2">
      <Rows ready={!!list} empty={!list?.length} icon={CreditCard} text={t('noData')}>
        <RankedList rows={(list ?? []).map((entry) => ({ key: entry.method, name: methodName(entry.method), note: `× ${number(entry.count)}`, amount: entry.total, value: money(entry.total) }))} />
      </Rows>
    </Section>
  );
}

function Tickets({ list }: { list: Order[] | null }) {
  const t = useTranslations('orders');
  const { money, dateTime } = useFormat();
  return (
    <Section icon={ClipboardList} color="blue" title={t('title')} action={<ViewAll href="/orders" />}>
      <Rows ready={!!list} empty={!list?.length} icon={ClipboardList} text={t('empty')}>
        <ul className="divide-y divide-border">
          {list?.map((order) => (
            <li key={order.id}>
              <Link href={`/orders?ticket=${order.id}`} className="flex items-center gap-3 px-5 py-2.5 text-sm outline-none transition-colors hover:bg-secondary focus-visible:bg-secondary">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{order.customer?.name || <bdi>{order.order_number}</bdi>}</span>
                  <span className="block truncate text-xs text-muted-foreground"><bdi>{dateTime(order.created_at)}</bdi></span>
                </span>
                {order.refund
                  ? <Badge tone="warning">{t(REFUND_LABELS[order.refund])}</Badge>
                  : <Badge tone={TICKET_TONES[order.status]}>{t(`status.${order.status}`)}</Badge>}
                <span className="font-semibold tabular-nums">{money(order.total)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Rows>
    </Section>
  );
}

function Appointments({ list }: { list: Visit[] | null }) {
  const t = useTranslations('calendar');
  const ts = useTranslations('staff');
  const { time } = useFormat();
  // Those still to come or in progress first; what is over only fills an otherwise empty list.
  const now = Date.now();
  const booked = (list ?? []).filter((entry) => !isGone(entry.visit_status));
  const ahead = booked.filter((entry) => entry.visit_status !== 'done' && Date.parse(entry.ends_at) > now);
  const rows = (ahead.length ? ahead : booked.slice(-LIST)).slice(0, LIST);
  return (
    <Section icon={CalendarDays} color="amber" title={t('title')} action={<ViewAll href="/appointments" />}>
      <Rows ready={!!list} empty={!rows.length} icon={CalendarDays} text={t('empty')}>
        <ul className="divide-y divide-border">
          {rows.map((entry) => (
            <li key={entry.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
              <bdi className="w-18 shrink-0 font-semibold tabular-nums">{time(entry.starts_at)}</bdi>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{entry.customer_name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {entry.lines.map((line) => line.name).join(', ')} · {[...new Set(entry.lines.map((line) => line.staff_name ?? ts('needsPerson')))].join(', ')}
                </span>
              </span>
              <Badge tone={APPOINTMENT_TONES[entry.visit_status]}>{t(stageKey(entry.visit_status, entry.stage))}</Badge>
            </li>
          ))}
        </ul>
      </Rows>
    </Section>
  );
}
