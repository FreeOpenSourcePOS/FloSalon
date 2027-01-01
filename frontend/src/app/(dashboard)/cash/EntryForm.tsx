'use client';

import type { ExpenseCategory } from '@shared/money-types';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { requestId } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { SwitchRow } from '@/components/ui/switch';
import { useMethodName } from '@/components/tickets/useMethodName';
import { useCategoryName } from './Report';

export type EntryKind = 'in' | 'out' | 'expense';

function useCategories() {
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [categories, setCategories] = useState<ExpenseCategory[] | null>(null);
  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/cash/categories');
      setCategories(data.categories);
    } catch (err) {
      setCategories((current) => current ?? []);
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc]);
  useEffect(() => { void load(); }, [load]);
  return { categories, setCategories };
}

/** Cash put in or taken out, or an expense. */
export function EntryForm({ kind, onSaved }: { kind: EntryKind; onSaved: () => void }) {
  const t = useTranslations('cash');
  const tr = useTranslations('receipt');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { moneyStep } = useFormat();
  const methodName = useMethodName();
  const categoryName = useCategoryName();
  const country = useAuthStore((state) => state.tenant?.country);
  const { categories } = useCategories();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [category, setCategory] = useState('');
  const [method, setMethod] = useState('cash');
  const [busy, setBusy] = useState(false);
  // Sent with every try, so that pressing twice or retrying records once.
  const [request] = useState(requestId);
  const expense = kind === 'expense';

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post('/cash/movements', {
        kind, amount, note, client_request_id: request, ...(expense ? { category_id: Number(category), method } : {}),
      });
      toast.success(tc('done'));
      onSaved();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <Field label={t('amount')} htmlFor="entry_amount">
        <Input
          id="entry_amount" type="number" inputMode="decimal" min={0} step={moneyStep} required autoFocus
          value={amount} onChange={(e) => setAmount(e.target.value)}
          problem={amount !== '' && Number(amount) === 0 ? t('aboveZero') : undefined}
        />
      </Field>
      {expense && (
        <>
          <Field label={t('category')} htmlFor="entry_category">
            <Select id="entry_category" required value={category} onChange={(e) => setCategory(e.target.value)} disabled={!categories}>
              <option value="" disabled>{categories ? t('chooseCategory') : tc('loading')}</option>
              {categories?.filter((one) => one.is_active).map((one) => <option key={one.id} value={one.id}>{categoryName(one.key, one.name)}</option>)}
            </Select>
          </Field>
          <Field label={t('paidBy')} htmlFor="entry_method">
            <Select id="entry_method" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="cash">{t('fromDrawer')}</option>
              {['card', ...(country === 'IN' ? ['upi'] : []), 'other'].map((one) => <option key={one} value={one}>{methodName(one)}</option>)}
            </Select>
          </Field>
        </>
      )}
      <Field label={t('note')} htmlFor="entry_note">
        <Input id="entry_note" required={!expense} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Button type="submit" className="w-full" disabled={busy}>{tr(`day${kind === 'in' ? 'In' : kind === 'out' ? 'Out' : 'Expense'}`)}</Button>
    </form>
  );
}

/** The owner's list of expense categories. One no longer used is hidden, since past expenses name it. */
export function Categories() {
  const t = useTranslations('cash');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const categoryName = useCategoryName();
  const { categories, setCategories } = useCategories();
  const [name, setName] = useState('');
  const taken = !!name.trim() && !!categories?.some((one) => categoryName(one.key, one.name).toLowerCase() === name.trim().toLowerCase());

  async function change(request: Promise<{ data: { categories: ExpenseCategory[] } }>) {
    try {
      setCategories((await request).data.categories);
      return true;
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      return false;
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!taken && await change(api.post('/cash/categories', { name }))) setName('');
  }

  if (!categories) return <Skeleton className="h-40 rounded-xl" />;
  return (
    <div className="space-y-4">
      <form onSubmit={add} className="flex items-start gap-2">
        <Field label={t('newCategory')} htmlFor="category_name" className="flex-1">
          <Input id="category_name" required autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} problem={taken ? t('categoryExists') : undefined} early />
        </Field>
        <Button type="submit" className="mt-6">{tc('add')}</Button>
      </form>
      <div className="space-y-3">
        {categories.map((one) => (
          <SwitchRow
            key={one.id}
            id={`category_${one.id}`}
            label={categoryName(one.key, one.name)}
            checked={!!one.is_active}
            onChange={(checked) => void change(api.put(`/cash/categories/${one.id}`, { is_active: checked }))}
          />
        ))}
      </div>
    </div>
  );
}
