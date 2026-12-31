'use client';

import { useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { isPhoneOk, toE164 } from '@/lib/phone';
import { offers, termsFor } from '@/lib/staff';
import type { Appointment, AppointmentService, Customer, Product, StaffMember } from '@/lib/types';
import { useAuthStore } from '@/store/auth';
import { PhoneInput } from '@/components/PhoneInput';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';

export interface Slot { staffId: string; date: string; time: string }

/** Books an appointment, or changes `editing`. Mount it anew for each one. */
export function AppointmentForm({ editing, slot, staff, products, onSaved }: {
  editing: Appointment | null;
  slot: Slot;
  staff: StaffMember[];
  products: Product[];
  onSaved: (appointment: Appointment) => void;
}) {
  const t = useTranslations('appointments');
  const tb = useTranslations('bill');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const tn = useTranslations('nav');
  const to = useTranslations('orders');
  const tp = useTranslations('pos');
  const ts = useTranslations('products');
  const tst = useTranslations('staff');
  const apiError = useApiError();
  const { money, number } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country) || '';

  const [linked, setLinked] = useState<{ id: string; name: string; phone?: string | null } | null>(
    editing?.customer_id ? { id: editing.customer_id, name: editing.customer_name, phone: editing.customer_phone } : null,
  );
  const [name, setName] = useState(editing?.customer_name ?? '');
  const [phone, setPhone] = useState(editing?.customer_phone ?? '');
  const [matches, setMatches] = useState<Customer[]>([]);
  const [services, setServices] = useState<AppointmentService[]>(editing?.services ?? []);
  const [staffId, setStaffId] = useState(slot.staffId);
  const [date, setDate] = useState(slot.date);
  const [time, setTime] = useState(slot.time);
  const [duration, setDuration] = useState(editing ? String(editing.duration_minutes) : '');
  const [notes, setNotes] = useState(editing?.notes ?? '');
  const [saving, setSaving] = useState(false);

  // Offers customers who already have this phone number or name.
  const search = linked ? '' : toE164(phone, country) ?? name.trim();
  useEffect(() => {
    setMatches([]);
    if (search.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      api.get('/customers-search', { params: { q: search } })
        .then(({ data }) => { if (current) setMatches(data.slice(0, 5)); })
        .catch(() => {});
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [search]);

  const productOf = (service: AppointmentService) => products.find((p) => p.id === service.product_id);
  const able = staff.filter((person) => person.id === staffId || (person.does_services
    && services.every((service) => { const product = productOf(service); return !product || offers(person, product); })));
  // Someone who has left still keeps the appointments booked with them.
  const gone = editing?.staff_id && !staff.some((person) => person.id === editing.staff_id) ? editing : null;

  /** A service being added takes the chosen person's price and length; a booked one keeps its own. */
  function chooseStaff(id: string) {
    const person = staff.find((one) => one.id === id);
    const next = services.map((service) => {
      const product = editing?.services.includes(service) ? undefined : productOf(service);
      return product ? { ...service, ...termsFor(person, product) } : service;
    });
    const minutes = (list: AppointmentService[]) => list.reduce((sum, service) => sum + service.duration_minutes, 0);
    setStaffId(id);
    changeServices(next, minutes(next) - minutes(services));
  }

  function changeServices(next: AppointmentService[], minutes: number) {
    setServices(next);
    const total = (Number(duration) || 0) + minutes;
    setDuration(total > 0 ? String(total) : '');
  }

  function addService(id: string) {
    const product = products.find((p) => p.id === id);
    if (!product) return;
    const terms = termsFor(staff.find((person) => person.id === staffId), product);
    changeServices([...services, { product_id: product.id, name: product.name, ...terms }], terms.duration_minutes);
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (services.length === 0) { toast.error(t('serviceMissing')); return; }
    if (!linked && !isPhoneOk(phone, country)) { toast.error(te('invalidPhone')); return; }
    setSaving(true);
    try {
      const body = {
        ...(linked ? { customer_id: linked.id } : { customer_id: null, customer_name: name, customer_phone: phone }),
        service_ids: services.map((service) => service.product_id),
        staff_id: staffId,
        starts_at: `${date}T${time}`,
        duration_minutes: Number(duration),
        notes,
      };
      const { data } = editing ? await api.put(`/appointments/${editing.id}`, body) : await api.post('/appointments', body);
      toast.success(tc('saved'));
      onSaved(data.appointment);
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      {linked ? (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-secondary p-3 text-sm">
          <Avatar name={linked.name} className="size-9 text-xs" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{linked.name}</div>
            {linked.phone && <bdi dir="ltr" className="text-muted-foreground">{linked.phone}</bdi>}
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => { setLinked(null); setName(''); setPhone(''); }}>{tc('remove')}</Button>
        </div>
      ) : (
        <>
          <Field label={tp('customerName')} htmlFor="appointment_name">
            <Input id="appointment_name" value={name} maxLength={200} autoComplete="off" onChange={(e) => setName(e.target.value)} required />
          </Field>
          <Field label={tp('customerPhone')} htmlFor="appointment_phone">
            <PhoneInput id="appointment_phone" value={phone} onChange={setPhone} defaultCountry={country} />
          </Field>
          {matches.length > 0 && (
            <div role="group" aria-label={tn('customers')} className="divide-y divide-border overflow-hidden rounded-xl border border-border">
              {matches.map((customer) => (
                <button key={customer.id} type="button" onClick={() => setLinked(customer)} className="flex w-full justify-between gap-3 px-3.5 py-2.5 text-start text-sm outline-none transition-colors hover:bg-secondary focus-visible:bg-secondary">
                  <span className="truncate">{customer.name}</span>
                  <bdi dir="ltr" className="text-muted-foreground">{customer.phone}</bdi>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <Field label={tn('services')} htmlFor="appointment_service">
        {services.length > 0 && (
          <ul className="mb-2 divide-y divide-border rounded-xl border border-border text-sm">
            {services.map((service, index) => (
              <li key={index} className="flex items-center gap-3 py-1.5 ps-3.5 pe-1.5">
                <span className="min-w-0 flex-1 truncate font-medium">{service.name}</span>
                <span className="text-muted-foreground">{tc('minutes', { count: number(service.duration_minutes) })}</span>
                <span className="tabular-nums">{money(service.price)}</span>
                <IconButton icon={Trash2} label={tc('remove')} name={service.name} destructive onClick={() => changeServices(services.filter((_, other) => other !== index), -service.duration_minutes)} />
              </li>
            ))}
          </ul>
        )}
        <Select id="appointment_service" value="" onChange={(e) => addService(e.target.value)}>
          <option value="">{t('addService')}</option>
          {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      </Field>

      <Field label={to('stylist')} htmlFor="appointment_staff" hint={staff.some((person) => person.does_services) ? undefined : tst('nobody')}>
        <Select id="appointment_staff" value={staffId} onChange={(e) => chooseStaff(e.target.value)} required>
          <option value="">{tp('assignStylist')}</option>
          {gone && <option value={gone.staff_id}>{gone.staff_name}</option>}
          {able.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </Select>
      </Field>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Field label={tb('date')} htmlFor="appointment_date">
          <Input id="appointment_date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </Field>
        <Field label={t('time')} htmlFor="appointment_time">
          <Input id="appointment_time" type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
        </Field>
        <Field label={ts('duration')} htmlFor="appointment_duration">
          <Input id="appointment_duration" type="number" min={1} max={1440} value={duration} onChange={(e) => setDuration(e.target.value)} required />
        </Field>
      </div>

      <Field label={t('notes')} htmlFor="appointment_notes">
        <Textarea
          id="appointment_notes"
          rows={2}
          maxLength={2000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </Field>
      <Button type="submit" size="lg" className="w-full" disabled={saving}>{tc('save')}</Button>
    </form>
  );
}
