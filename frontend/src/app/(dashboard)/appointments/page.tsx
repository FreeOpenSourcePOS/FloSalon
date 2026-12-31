'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import type { Appointment, Product, StaffMember } from '@/lib/types';
import { useAuthStore, useCan } from '@/store/auth';
import { AppointmentDetails } from '@/components/appointments/AppointmentDetails';
import { AppointmentForm, type Slot } from '@/components/appointments/AppointmentForm';
import { DayGrid } from '@/components/appointments/DayGrid';
import { STATUS_TONES } from '@/components/appointments/status';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DateInput } from '@/components/ui/date-input';
import { EmptyState } from '@/components/ui/empty-state';
import { IconButton } from '@/components/ui/icon-button';
import { LiveNote } from '@/components/ui/live-note';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { Skeleton } from '@/components/ui/skeleton';

interface Day {
  today: string;
  start_date: string;
  starts_at: string;
  ends_at: string;
  appointments: Appointment[];
}

const shiftDate = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export default function AppointmentsPage() {
  const t = useTranslations('appointments');
  const tb = useTranslations('bill');
  const tc = useTranslations('common');
  const td = useTranslations('dashboard');
  const ts = useTranslations('staff');
  const apiError = useApiError();
  const { fullDate, time } = useFormat();
  const user = useAuthStore((state) => state.user);
  const canManage = useCan('appointments.manage');
  const [day, setDay] = useState<Day | null>(null);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [form, setForm] = useState<{ editing: Appointment | null; slot: Slot } | null>(null);
  const latest = useRef(0);
  /** The date last asked for, which a live update fetches again. */
  const asked = useRef<string | undefined>(undefined);

  /** Without a date the API answers with the store's current business day. */
  const load = useCallback(async (date?: string, quiet = false) => {
    const id = ++latest.current;
    asked.current = date;
    try {
      const { data } = await api.get('/appointments', { params: { start_date: date } });
      if (id === latest.current) setDay(data);
    } catch (err) {
      if (id === latest.current && !quiet) toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadChoices = useCallback(async (quiet = false) => {
    if (!canManage) return;
    try {
      const [staffRes, productsRes] = await Promise.all([
        api.get('/staff', { params: { active: 'true' } }),
        api.get('/products', { params: { active: 'true', kind: 'service' } }),
      ]);
      setStaff(staffRes.data.staff);
      setProducts(productsRes.data.products);
    } catch (err) {
      if (!quiet) toast.error(apiError(err, tc('loadFailed')));
    }
  }, [canManage, apiError, tc]);

  useEffect(() => {
    void loadChoices();
  }, [loadChoices]);

  const live = useLive(['visits', 'schedule'], () => void load(asked.current, true));
  useLive(['staff'], () => void loadChoices(true));

  // A booking whose person has left can be without one.
  const appointments = (day?.appointments ?? []).map((appointment) => (appointment.staff_id ? appointment
    : { ...appointment, staff_id: '', staff_name: ts('needsPerson') }));
  const opened = appointments.find((appointment) => appointment.id === openId) ?? null;

  // Who does services always has a column; anyone else gets one on days they are booked.
  const columns = new Map<string, string>();
  if (canManage) {
    for (const person of staff.filter((one) => one.does_services)) columns.set(person.id, person.name);
  } else if (user) columns.set(user.id, user.name);
  for (const appointment of appointments) columns.set(appointment.staff_id, appointment.staff_name);

  function edit(appointment: Appointment) {
    setOpenId(null);
    const [date, start] = appointment.local_start.split('T');
    setForm({ editing: appointment, slot: { staffId: appointment.staff_id, date, time: start } });
  }

  function create(staffId = '', localStart = `${day!.start_date}T`) {
    const [date, start] = localStart.split('T');
    setForm({ editing: null, slot: { staffId, date, time: start } });
  }

  return (
    <div className="mx-auto max-w-[100rem] space-y-5 lg:flex lg:h-full lg:flex-col lg:gap-5 lg:space-y-0">
      <PageHeader title={t('title')} note={day ? <bdi>{fullDate(day.start_date)}</bdi> : ''}>
        <LiveNote live={live} />
        {day && (
          <div className="flex flex-wrap items-center gap-2">
            <IconButton icon={ChevronLeft} label={t('previousDay')} variant="outline" size="icon" className="[&_svg]:rtl:-scale-x-100" onClick={() => load(shiftDate(day.start_date, -1))} />
            <Button variant="outline" disabled={day.start_date === day.today} onClick={() => load()}>{t('today')}</Button>
            <IconButton icon={ChevronRight} label={t('nextDay')} variant="outline" size="icon" className="[&_svg]:rtl:-scale-x-100" onClick={() => load(shiftDate(day.start_date, 1))} />
            <DateInput
              key={day.start_date}
              aria-label={tb('date')}
              pickerLabel={td('openDatePicker')}
              defaultValue={day.start_date}
              onChange={(e) => { if (e.target.value >= '2000-01-01') void load(e.target.value); }}
            />
          </div>
        )}
        {canManage && day && (
          <Button onClick={() => create()}><Plus className="size-4" /> {t('add')}</Button>
        )}
      </PageHeader>

      {!day && <Skeleton className="h-96 rounded-2xl" />}
      {day && (
        <>
          <div className="hidden min-h-0 flex-1 flex-col lg:flex">
            <DayGrid
              appointments={appointments}
              staff={[...columns].map(([id, name]) => ({ id, name }))}
              dayStart={day.starts_at}
              dayEnd={day.ends_at}
              onOpen={(appointment) => setOpenId(appointment.id)}
              onPick={canManage ? create : undefined}
            />
          </div>
          <div className="space-y-3 lg:hidden">
            {appointments.length === 0 && <Card><EmptyState icon={CalendarDays} text={t('empty')} className="min-h-72" /></Card>}
            {appointments.map((appointment) => (
              <button
                key={appointment.id}
                type="button"
                onClick={() => setOpenId(appointment.id)}
                className="flex w-full items-center gap-4 rounded-2xl border border-border bg-card px-4 py-3 text-start text-sm shadow-sm outline-none transition-colors hover:border-primary focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <span className="w-18 shrink-0 tabular-nums">
                  <span className="block font-semibold"><bdi>{time(appointment.starts_at)}</bdi></span>
                  <span className="block text-xs text-muted-foreground"><bdi>{time(appointment.ends_at)}</bdi></span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{appointment.customer_name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{appointment.services.map((service) => service.name).join(', ')} · {appointment.staff_name}</span>
                </span>
                <Badge tone={STATUS_TONES[appointment.status]}>{t(`status.${appointment.status}`)}</Badge>
              </button>
            ))}
          </div>
        </>
      )}

      <Modal open={!!opened} onClose={() => setOpenId(null)} title={opened?.customer_name || ''}>
        {opened && <AppointmentDetails key={opened.id} appointment={opened} onChanged={() => load(day!.start_date)} onEdit={() => edit(opened)} />}
      </Modal>
      <Modal open={!!form} onClose={() => setForm(null)} title={form?.editing ? t('edit') : t('add')}>
        {form && (
          <AppointmentForm
            editing={form.editing}
            slot={form.slot}
            staff={staff}
            products={products}
            onSaved={(appointment) => { setForm(null); void load(appointment.business_date); }}
          />
        )}
      </Modal>
    </div>
  );
}
