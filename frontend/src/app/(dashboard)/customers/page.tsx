'use client';

import { useCallback, useEffect, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { isPhoneOk } from '@/lib/phone';
import type { Customer } from '@/lib/types';
import { useAuthStore } from '@/store/auth';
import { PhoneInput } from '@/components/PhoneInput';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';

const EMPTY_FORM = { name: '', phone: '', email: '', address: '', gstin: '', customer_state_code: '' };

export default function CustomersPage() {
  const t = useTranslations('customers');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const apiError = useApiError();
  const { money, number } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Customer | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const set = (values: Partial<typeof form>) => setForm((current) => ({ ...current, ...values }));

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/customers', { params: search.trim() ? { search: search.trim() } : {} });
      setCustomers(data.data);
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [search, apiError, tc]);

  useEffect(() => {
    const timer = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  function openForm(customer: Customer | null) {
    setEditing(customer);
    setForm(customer ? {
      name: customer.name, phone: customer.phone || '', email: customer.email || '', address: customer.address || '',
      gstin: customer.gstin || '', customer_state_code: customer.customer_state_code || '',
    } : EMPTY_FORM);
    setOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    // Numbers saved by older versions may not be valid; the API keeps one that was not edited.
    if (form.phone !== (editing?.phone || '') && !isPhoneOk(form.phone, country)) {
      toast.error(te('invalidPhone'));
      return;
    }
    const payload = country === 'IN' ? form : { ...form, gstin: undefined, customer_state_code: undefined };
    try {
      if (editing) await api.put(`/customers/${editing.id}`, payload);
      else await api.post('/customers', payload);
      toast.success(editing ? t('updated') : t('added'));
      setOpen(false);
      load();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <Button onClick={() => openForm(null)}>
          <Plus className="h-4 w-4" /> {t('add')}
        </Button>
      </div>

      <div className="relative mb-4 max-w-sm">
        <Search className="absolute start-2.5 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
        <Input placeholder={t('search')} aria-label={t('search')} value={search} onChange={(e) => setSearch(e.target.value)} className="ps-8" />
      </div>

      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table className="w-full text-sm">
          <thead className="bg-[var(--secondary)] text-start">
            <tr>
              <th className="p-3 text-start">{tc('name')}</th>
              <th className="p-3 text-start">{tc('phone')}</th>
              <th className="p-3 text-start">{t('visits')}</th>
              <th className="p-3 text-start">{t('totalSpent')}</th>
              <th className="p-3 text-start">{t('points')}</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {customers.map((c) => (
              <tr key={c.id} className="border-t border-[var(--border)] hover:bg-[var(--secondary)]">
                <td className="p-3 font-medium">{c.name}</td>
                <td className="p-3"><bdi dir="ltr">{c.phone || '—'}</bdi></td>
                <td className="p-3">{number(c.visits_count ?? 0)}</td>
                <td className="p-3">{money(c.total_spent || 0)}</td>
                <td className="p-3">{number(c.loyalty_points)}</td>
                <td className="p-3 text-end">
                  <button className="text-sm underline" onClick={() => openForm(c)}>{tc('edit')}</button>
                </td>
              </tr>
            ))}
            {customers.length === 0 && (
              <tr><td colSpan={6} className="p-6 text-center text-[var(--muted-foreground)]">{t('empty')}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? t('edit') : t('add')}>
        <form onSubmit={handleSubmit} className="space-y-3">
          <Field label={tc('name')} htmlFor="customer_name">
            <Input id="customer_name" value={form.name} onChange={(e) => set({ name: e.target.value })} required />
          </Field>
          <Field label={tc('phone')} htmlFor="customer_phone">
            <PhoneInput id="customer_phone" value={form.phone} onChange={(phone) => set({ phone })} defaultCountry={country} />
          </Field>
          <Field label={tc('email')} htmlFor="customer_email">
            <Input id="customer_email" type="email" dir="ltr" value={form.email} onChange={(e) => set({ email: e.target.value })} />
          </Field>
          <Field label={tc('address')} htmlFor="customer_address">
            <Input id="customer_address" value={form.address} onChange={(e) => set({ address: e.target.value })} />
          </Field>
          {country === 'IN' && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="GSTIN" htmlFor="customer_gstin">
                <Input id="customer_gstin" dir="ltr" maxLength={15} value={form.gstin} onChange={(e) => set({ gstin: e.target.value.toUpperCase() })} />
              </Field>
              <Field label={tc('stateCode')} htmlFor="customer_state">
                <Input id="customer_state" dir="ltr" inputMode="numeric" maxLength={2} value={form.customer_state_code} onChange={(e) => set({ customer_state_code: e.target.value })} />
              </Field>
            </div>
          )}
          <Button type="submit" className="w-full">{tc('save')}</Button>
        </form>
      </Modal>
    </div>
  );
}
