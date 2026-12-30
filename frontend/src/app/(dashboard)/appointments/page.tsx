'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Appointment, Product, StaffMember } from '@/lib/types';
import { useAuthStore, useCan } from '@/store/auth';
import { AppointmentDetails } from '@/components/appointments/AppointmentDetails';
import { AppointmentForm, type Slot } from '@/components/appointments/AppointmentForm';
import { DayGrid } from '@/components/appointments/DayGrid';
import { STATUS_TONES } from '@/components/appointments/status';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';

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

  /** Without a date the API answers with the store's current business day. */
  const load = useCallback(async (date?: string) => {
    const id = ++latest.current;
    try {
      const { data } = await api.get('/appointments', { params: { start_date: date } });
      if (id === latest.current) setDay(data);
    } catch (err) {
      if (id === latest.current) toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!canManage) return;
    Promise.all([
      api.get('/staff', { params: { active: 'true' } }),
      api.get('/products', { params: { active: 'true', kind: 'service' } }),
    ]).then(([staffRes, productsRes]) => {
      setStaff(staffRes.data.staff);
      setProducts(productsRes.data.products);
    }).catch((err) => toast.error(apiError(err, tc('loadFailed'))));
  }, [canManage, apiError, tc]);

  const appointments = day?.appointments ?? [];
  const opened = appointments.find((appointment) => appointment.id === openId) ?? null;

  // Stylists always have a column; anyone else gets one on days they are booked.
  const columns = new Map<string, string>();
  if (canManage) {
    const stylists = staff.filter((person) => person.role === 'stylist');
    for (const person of stylists.length ? stylists : staff) columns.set(person.id, person.name);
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
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        {day && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="icon" aria-label={t('previousDay')} onClick={() => load(shiftDate(day.start_date, -1))}>
              <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" />
            </Button>
            <Button variant="outline" size="icon" aria-label={t('nextDay')} onClick={() => load(shiftDate(day.start_date, 1))}>
              <ChevronRight className="h-4 w-4 rtl:-scale-x-100" />
            </Button>
            <Button variant="outline" disabled={day.start_date === day.today} onClick={() => load()}>{t('today')}</Button>
            <Input
              key={day.start_date}
              type="date"
              aria-label={tb('date')}
              defaultValue={day.start_date}
              onChange={(e) => { if (e.target.value >= '2000-01-01') void load(e.target.value); }}
              className="w-40"
            />
          </div>
        )}
        {canManage && day && (
          <Button className="ms-auto" onClick={() => create()}><Plus className="h-4 w-4" /> {t('add')}</Button>
        )}
      </div>

      {!day && <p className="text-sm text-[var(--muted-foreground)]">{tc('loading')}</p>}
      {day && (
        <>
          <p className="mb-3 text-sm font-medium" aria-live="polite">{fullDate(day.start_date)}</p>
          <div className="hidden lg:block">
            <DayGrid
              appointments={appointments}
              staff={[...columns].map(([id, name]) => ({ id, name }))}
              dayStart={day.starts_at}
              dayEnd={day.ends_at}
              onOpen={(appointment) => setOpenId(appointment.id)}
              onPick={canManage ? create : undefined}
            />
          </div>
          <div className="space-y-2 lg:hidden">
            {appointments.length === 0 && <p className="text-sm text-[var(--muted-foreground)]">{t('empty')}</p>}
            {appointments.map((appointment) => (
              <button
                key={appointment.id}
                type="button"
                onClick={() => setOpenId(appointment.id)}
                className="block w-full rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 text-start text-sm hover:border-[var(--primary)]"
              >
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold"><bdi>{time(appointment.starts_at)} – {time(appointment.ends_at)}</bdi></span>
                  <Badge tone={STATUS_TONES[appointment.status]}>{t(`status.${appointment.status}`)}</Badge>
                </span>
                <span className="block font-medium">{appointment.customer_name}</span>
                <span className="block text-[var(--muted-foreground)]">{appointment.services.map((service) => service.name).join(', ')}</span>
                <span className="block text-[var(--muted-foreground)]">{appointment.staff_name}</span>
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
