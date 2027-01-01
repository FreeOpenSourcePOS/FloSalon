'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Gift, Pencil, Plus, Users } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { isPhoneOk } from '@/lib/phone';
import type { Customer } from '@/lib/types';
import { useAuthStore } from '@/store/auth';
import { PointsDialog } from '@/components/loyalty/PointsDialog';
import { PhoneInput } from '@/components/PhoneInput';
import { Person } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { SearchInput } from '@/components/ui/search-input';

const EMPTY_FORM = { name: '', phone: '', email: '', address: '', gstin: '', customer_state_code: '' };

export default function CustomersPage() {
  const t = useTranslations('customers');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const apiError = useApiError();
  const { money, number } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const [customers, setCustomers] = useState<Customer[] | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Customer | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [pointsOf, setPointsOf] = useState<Customer | null>(null);
  const set = (values: Partial<typeof form>) => setForm((current) => ({ ...current, ...values }));

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/customers', { params: search.trim() ? { search: search.trim() } : {} });
      setCustomers(data.data);
    } catch (err) {
      setCustomers((current) => current ?? []);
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
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHeader title={t('title')}>
        <Button onClick={() => openForm(null)}><Plus className="size-4" /> {t('add')}</Button>
      </PageHeader>
      <SearchInput label={t('search')} value={search} onChange={setSearch} className="max-w-md" />

      <DataTable
        loading={!customers}
        empty={customers?.length === 0}
        icon={Users}
        emptyText={t('empty')}
        columns={[{ label: tc('name') }, { label: tc('phone') }, { label: t('visits'), end: true }, { label: t('points'), end: true }, { label: t('totalSpent'), end: true }, { label: '' }]}
      >
        {customers?.map((c) => (
          <tr key={c.id}>
            <td>
              <Link href={`/customers/card?id=${c.id}`} className="block rounded-lg outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
                <Person name={c.name} note={c.email && <bdi dir="ltr">{c.email}</bdi>} />
              </Link>
            </td>
            <td className="whitespace-nowrap tabular-nums"><bdi dir="ltr">{c.phone || '—'}</bdi></td>
            <td className="text-end tabular-nums">{number(c.visits_count ?? 0)}</td>
            <td className="text-end tabular-nums">{number(c.loyalty_points)}</td>
            <td className="whitespace-nowrap text-end font-semibold tabular-nums">{money(c.total_spent || 0)}</td>
            <td className="whitespace-nowrap text-end">
              <IconButton icon={Gift} label={t('points')} name={c.name} onClick={() => setPointsOf(c)} />
              <IconButton icon={Pencil} label={tc('edit')} name={c.name} onClick={() => openForm(c)} />
            </td>
          </tr>
        ))}
      </DataTable>

      <PointsDialog customer={pointsOf} onClose={() => setPointsOf(null)} onChanged={load} />

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? t('edit') : t('add')}>
        <form onSubmit={handleSubmit} className="space-y-4">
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
          <Button type="submit" size="lg" className="w-full">{tc('save')}</Button>
        </form>
      </Modal>
    </div>
  );
}
