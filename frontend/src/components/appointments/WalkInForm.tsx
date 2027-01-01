'use client';

/** A client who just came in: name and phone if wanted, services, and who does them. */
import { Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { ClientAlerts } from '@/components/clients/ClientAlerts';
import { useClientByPhone } from '@/components/clients/useClientByPhone';
import { PhoneInput } from '@/components/PhoneInput';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import api from '@/lib/api';
import { isPhoneOk } from '@/lib/phone';
import type { Visit } from '@/lib/types';
import { useAuthStore } from '@/store/auth';
import { useFailure } from './api';
import { newLine, type FormLine } from './formState';
import type { Choices, Schedule } from './model';
import { PersonSelect } from './PersonSelect';

export function WalkInForm({ schedule, choices, onSaved }: {
  schedule: Schedule;
  choices: Choices;
  onSaved: (visit: Visit) => Promise<void> | void;
}) {
  const t = useTranslations('calendar');
  const tc = useTranslations('common');
  const tp = useTranslations('pos');
  const ts = useTranslations('schedule');
  const te = useTranslations('errors');
  const failure = useFailure();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  // Sent with every try, so that pressing twice or retrying books once. Not randomUUID: that needs https.
  const [requestId] = useState(() => `walk-in-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [lines, setLines] = useState<FormLine[]>([]);
  const [saving, setSaving] = useState(false);
  const known = useClientByPhone(phone);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!lines.length) return void toast.error(t('serviceMissing'));
    if (!isPhoneOk(phone, country)) return void toast.error(te('invalidPhone'));
    setSaving(true);
    try {
      const { data } = await api.post('/appointments/walk-in', {
        client_request_id: requestId,
        customer_name: name.trim() || t('walkIn'),
        ...(phone ? { customer_phone: phone } : {}),
        lines: lines.map((line) => ({ service_id: line.service_id, staff_id: line.staff })),
      });
      toast.success(tc('saved'));
      await onSaved(data.appointment);
    } catch (err) {
      toast.error(failure(err));
      setSaving(false);
    }
  }

  function addService(id: string) {
    const product = choices.products.find((one) => one.id === id);
    if (product) setLines([...lines, newLine(product.id, product.name, 'any')]);
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <Field label={t('walkInName')} htmlFor="walkin_name">
        <Input id="walkin_name" value={name} maxLength={200} autoComplete="off" autoFocus placeholder={t('walkIn')} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={tp('customerPhone')} htmlFor="walkin_phone">
        <PhoneInput id="walkin_phone" value={phone} onChange={setPhone} defaultCountry={country} />
      </Field>
      <ClientAlerts customerId={known} serviceIds={lines.map((line) => line.service_id)} />
      {lines.length > 0 && (
        <ul className="space-y-2">
          {lines.map((line) => (
            <li key={line.key} className="space-y-2 rounded-xl border border-border p-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">{line.name}</span>
                <IconButton icon={Trash2} label={tc('remove')} name={line.name} destructive onClick={() => setLines(lines.filter((one) => one.key !== line.key))} />
              </div>
              <PersonSelect
                id={`walkin_${line.key}`}
                label={`${ts('staffMember')}: ${line.name}`}
                value={line.staff}
                serviceId={line.service_id}
                schedule={schedule}
                choices={choices}
                onChange={(staff) => setLines(lines.map((one) => (one.key === line.key ? { ...one, staff } : one)))}
              />
            </li>
          ))}
        </ul>
      )}
      <Select aria-label={t('addService')} value="" onChange={(e) => addService(e.target.value)}>
        <option value="">{t('addService')}</option>
        {choices.products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
      </Select>
      <Button type="submit" size="lg" className="w-full" disabled={saving}>{t('walkInAdd')}</Button>
    </form>
  );
}
