'use client';

import type { BillTips } from '@shared/pay';
import { HandCoins } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Bill } from '@/lib/types';
import { requestId } from '@/lib/utils';
import { useCan } from '@/store/auth';
import { TipField } from '@/components/pay/TipField';
import { PaymentMethodSelect } from '@/components/tickets/PaymentMethodSelect';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

/** The tips of a paid bill: who gets them, and a tip added afterwards. */
export function TipActions({ bill, onChanged }: { bill: Bill; onChanged?: () => Promise<unknown> }) {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const { money } = useFormat();
  const canBill = useCan('bills.manage');
  const [tips, setTips] = useState<BillTips | null>(null);
  const [failed, setFailed] = useState(false);
  const [form, setForm] = useState<'add' | 'split' | null>(null);

  const load = useCallback(async () => {
    if (!canBill) return;
    try {
      const { data } = await api.get(`/pay/bills/${bill.id}/tips`);
      setTips(data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [bill.id, canBill]);
  // A new `bill` object means the ticket was fetched again, so its tips may have changed too.
  useEffect(() => { void load(); }, [load, bill]);

  if (!canBill) return null;
  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
      </p>
    );
  }
  if (!tips) return <Skeleton className="h-9 rounded-xl" />;

  const saved = async () => {
    setForm(null);
    await Promise.all([load(), onChanged?.()]);
  };
  const name = (id: string) => tips.people.find((person) => person.id === id)?.name ?? '—';

  return (
    <div className="space-y-3">
      {tips.total > 0 && (
        <div className="rounded-xl border border-border px-4 py-2 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="font-medium">{tp('tip', { amount: money(tips.total) })}</span>
            {tips.locked
              ? <span className="text-xs text-muted-foreground">{t('paidOut')}</span>
              : <Button variant="ghost" size="sm" aria-expanded={form === 'split'} onClick={() => setForm(form === 'split' ? null : 'split')}>{t('changeSplit')}</Button>}
          </div>
          <p className="text-xs text-muted-foreground">
            {tips.shares.map((row) => `${name(row.staff_id)} ${money(row.amount)}`).join(' · ') || t('nobodyNamed')}
          </p>
        </div>
      )}
      {form === 'split' && !tips.locked && <SplitForm bill={bill} tips={tips} onClose={() => setForm(null)} onSaved={saved} />}
      {form === 'add'
        ? <AddForm bill={bill} onClose={() => setForm(null)} onSaved={saved} />
        : <Button variant="outline" className="w-full" onClick={() => setForm('add')}><HandCoins className="h-4 w-4" /> {t('addTip')}</Button>}
    </div>
  );
}

function AddForm({ bill, onClose, onSaved }: { bill: Bill; onClose: () => void; onSaved: () => Promise<void> }) {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const tp = useTranslations('payment');
  const apiError = useApiError();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [busy, setBusy] = useState(false);
  // Sent again when the save is tried again, so the tip is not taken twice.
  const request = useRef('');

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      request.current ||= requestId();
      await api.post(`/bills/${bill.id}/tip`, { method, tip: Number(amount), client_request_id: request.current });
      toast.success(t('tipSaved'));
      await onSaved();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <TipField id="tip_add" value={amount} onChange={setAmount} />
      <Field label={tp('method')}>
        <PaymentMethodSelect value={method} onChange={setMethod} allowWallet={false} />
      </Field>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={onClose}>{tc('back')}</Button>
        <Button type="submit" className="flex-1" disabled={busy || !(Number(amount) > 0)}>{t('addTip')}</Button>
      </div>
    </form>
  );
}

function SplitForm({ bill, tips, onClose, onSaved }: { bill: Bill; tips: BillTips; onClose: () => void; onSaved: () => Promise<void> }) {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { money, moneyStep, roundMoney } = useFormat();
  const [amounts, setAmounts] = useState(() => tips.shares.map((row) => ({ staff_id: row.staff_id, amount: String(row.amount) })));
  const [busy, setBusy] = useState(false);
  const sum = roundMoney(amounts.reduce((all, row) => all + (Number(row.amount) || 0), 0));
  const short = sum !== tips.total;
  const others = tips.people.filter((person) => person.is_active && !amounts.some((row) => row.staff_id === person.id));

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.put(`/pay/bills/${bill.id}/tips`, {
        shares: amounts.filter((row) => Number(row.amount) > 0).map((row) => ({ staff_id: row.staff_id, share: Number(row.amount) })),
      });
      toast.success(t('tipSaved'));
      await onSaved();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3 rounded-xl bg-secondary p-3">
      {amounts.map((row, index) => {
        const person = tips.people.find((entry) => entry.id === row.staff_id);
        return (
          <Field key={row.staff_id} label={person?.name ?? '—'} htmlFor={`tip_${row.staff_id}`}>
            <Input id={`tip_${row.staff_id}`} type="number" inputMode="decimal" min={0} step={moneyStep} autoFocus={index === 0}
              value={row.amount} className="text-end tabular-nums"
              onChange={(e) => setAmounts(amounts.map((other) => (other === row ? { ...row, amount: e.target.value } : other)))} />
          </Field>
        );
      })}
      {others.length > 0 && (
        <Field label={t('addPerson')} htmlFor="tip_person">
          <Select id="tip_person" value="" onChange={(e) => setAmounts([...amounts, { staff_id: e.target.value, amount: '' }])}>
            <option value="">—</option>
            {others.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </Select>
        </Field>
      )}
      <p role="status" className={`text-end text-sm tabular-nums ${short ? 'text-destructive' : 'text-muted-foreground'}`}>
        {short ? t('mustAddUp', { amount: money(tips.total), sum: money(sum) }) : money(sum)}
      </p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={onClose}>{tc('back')}</Button>
        <Button type="submit" className="flex-1" disabled={busy || short}>{tc('save')}</Button>
      </div>
    </form>
  );
}
