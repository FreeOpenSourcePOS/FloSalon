'use client';

import axios from 'axios';
import { BadgePercent } from 'lucide-react';
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { Approval, Approver } from '@shared/money-types';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Order } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';

interface Need {
  percent: number;
  limit: number;
  approvers: Approver[];
}

/** A manager's or owner's PIN for what the server refuses to one person alone. */
export function useApproval() {
  const t = useTranslations('discounts');
  const [need, setNeed] = useState<Need | null>(null);
  const [approverId, setApproverId] = useState('');
  const [pin, setPin] = useState('');
  const [problem, setProblem] = useState('');

  return {
    need, approverId, setApproverId, pin, problem,
    setPin(value: string) { setPin(value); setProblem(''); },
    /** To send along; nothing until a refusal was answered. */
    approval: (need && approverId && pin ? { approver_id: approverId, pin } : undefined) as Approval | undefined,
    reset() { setNeed(null); setPin(''); setProblem(''); },
    /** True when a failed request asks for approval, which the form then shows. */
    refused(error: unknown): boolean {
      const data = axios.isAxiosError(error) ? error.response?.data as (Need & { code?: string }) | undefined : undefined;
      if (data?.code === 'approval_needed') {
        const able = data.approvers.filter((approver) => approver.has_pin);
        setNeed(data);
        setApproverId((current) => (able.some((approver) => approver.id === current) ? current : able[0]?.id ?? ''));
      } else if (data?.code === 'wrong_pin' || data?.code === 'pin_blocked') {
        setProblem(t(data.code === 'wrong_pin' ? 'wrongPin' : 'pinBlocked'));
      } else {
        return false;
      }
      setPin('');
      return true;
    },
  };
}

export function ApprovalFields({ state }: { state: ReturnType<typeof useApproval> }) {
  const t = useTranslations('discounts');
  const { number } = useFormat();
  const { need, problem } = state;
  if (!need) return null;
  const able = need.approvers.some((approver) => approver.has_pin);

  return (
    <div className="space-y-3 rounded-xl border border-border p-3">
      <p role="status" className="text-sm">{t('needs', { percent: number(need.percent), limit: number(need.limit) })}</p>
      {able ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('approver')} htmlFor="approver">
            <Select id="approver" className="w-full" value={state.approverId} onChange={(e) => { state.setApproverId(e.target.value); state.setPin(''); }}>
              {need.approvers.map((approver) => (
                <option key={approver.id} value={approver.id} disabled={!approver.has_pin}>
                  {approver.has_pin ? approver.name : t('noPin', { name: approver.name })}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('pin')} htmlFor="approver_pin">
            <Input id="approver_pin" type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={state.pin}
              onChange={(e) => state.setPin(e.target.value)} required autoFocus />
          </Field>
        </div>
      ) : (
        <Notice>{t(need.approvers.length ? 'nobodyHasPin' : 'nobodyCan')}</Notice>
      )}
      {problem && <p role="alert" className="text-sm font-medium text-destructive">{problem}</p>}
    </div>
  );
}

/** On an unpaid ticket: what is taken off, and the way to change it. */
export function DiscountButton({ order, onSaved }: { order: Order; onSaved: () => unknown }) {
  const t = useTranslations('discounts');
  const { money } = useFormat();
  const [open, setOpen] = useState(false);

  return (
    <>
      {order.discount_amount > 0 && (
        <div className="flex justify-between gap-3 text-sm">
          <span className="min-w-0 truncate text-muted-foreground">
            {t('discount')}{order.discount_reason && ` · ${order.discount_reason}`}
          </span>
          <span className="tabular-nums">−{money(order.discount_amount)}</span>
        </div>
      )}
      <Button variant="outline" className="w-full" onClick={() => setOpen(true)}>
        <BadgePercent className="h-4 w-4" /> {t('title')}
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('title')}>
        <DiscountForm order={order} onDone={() => { setOpen(false); void onSaved(); }} />
      </Modal>
    </>
  );
}

function DiscountForm({ order, onDone }: { order: Order; onDone: () => void }) {
  const t = useTranslations('discounts');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { money, number, moneyStep } = useFormat();
  const approval = useApproval();
  const items = (order.items ?? []).filter((item) => item.status !== 'cancelled');
  const [mode, setMode] = useState<'discount' | 'price'>('discount');
  const [type, setType] = useState<'percentage' | 'fixed'>(order.discount_type === 'fixed' ? 'fixed' : 'percentage');
  const [value, setValue] = useState(order.discount_value ? String(order.discount_value) : '');
  const [itemId, setItemId] = useState<number | undefined>(items[0]?.id);
  const item = items.find((entry) => entry.id === itemId);
  const [price, setPrice] = useState(String(items[0]?.unit_price ?? ''));
  const [reason, setReason] = useState('');
  const [limit, setLimit] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Only a hint: the server checks the limit whatever is shown here.
    api.get('/discounts/limits').then(({ data }) => setLimit(data.limit)).catch(() => {});
  }, []);

  const percent = type === 'percentage' ? Number(value) : order.subtotal ? (Number(value) * 100) / order.subtotal : 0;
  const limitHint = limit === null ? undefined
    : mode === 'discount' && percent > limit ? t('overLimit') : t('limit', { percent: number(limit) });

  /** A change makes the last refusal stale. */
  const change = <T,>(set: (next: T) => void) => (next: T) => { set(next); approval.reset(); };

  async function send(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await work();
      toast.success(success);
      onDone();
    } catch (err) {
      if (!approval.refused(err)) toast.error(apiError(err, tc('saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  const discount = async (body: object) => {
    const { data } = await api.post('/bills/generate', { order_id: order.id });
    await api.post(`/bills/${data.bill.id}/applyDiscount`, body);
  };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const shared = { reason: reason.trim(), approval: approval.approval };
    if (mode === 'price') {
      void send(() => api.post(`/orders/${order.id}/items/${itemId}/price`, { ...shared, price: Number(price) }), t('priceSaved'));
    } else {
      void send(() => discount({ ...shared, type, value: Number(value) }), t('saved'));
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {items.length > 0 && (
        <Segmented label={t('title')} value={mode} onChange={change(setMode)} className="flex"
          options={[{ value: 'discount', label: t('discount') }, { value: 'price', label: t('itemPrice') }]} />
      )}
      {mode === 'discount' ? (
        <div className="flex flex-wrap items-start gap-3">
          <Segmented label={t('type')} value={type} onChange={change(setType)}
            options={[{ value: 'percentage', label: t('percent') }, { value: 'fixed', label: t('amount') }]} className="mt-5" />
          <Field label={t(type === 'percentage' ? 'percent' : 'amount')} htmlFor="discount_value" hint={limitHint} className="min-w-40 flex-1">
            <Input id="discount_value" type="number" min={0} max={type === 'percentage' ? 100 : undefined}
              step={type === 'percentage' ? 'any' : moneyStep} value={value} onChange={(e) => change(setValue)(e.target.value)} required />
          </Field>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('item')} htmlFor="price_item">
            <Select id="price_item" className="w-full" value={itemId} onChange={(e) => {
              const next = items.find((entry) => entry.id === Number(e.target.value));
              change(setItemId)(next?.id);
              setPrice(String(next?.unit_price ?? ''));
            }}>
              {items.map((entry) => <option key={entry.id} value={entry.id}>{entry.product_name}</option>)}
            </Select>
          </Field>
          <Field label={t('newPrice')} htmlFor="new_price" hint={item && t('listPrice', { price: money(item.list_price ?? item.unit_price) })}>
            <Input id="new_price" type="number" min={0} step={moneyStep} value={price} onChange={(e) => change(setPrice)(e.target.value)} required />
          </Field>
        </div>
      )}
      <Field label={t('reason')} htmlFor="discount_reason">
        <Input id="discount_reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} required />
      </Field>
      <ApprovalFields state={approval} />
      <div className="flex flex-wrap justify-end gap-2">
        {mode === 'discount' && order.discount_amount > 0 && (
          <Button type="button" variant="outline" className="me-auto" disabled={busy}
            onClick={() => void send(() => discount({ type: 'fixed', value: 0 }), t('removed'))}>
            {t('remove')}
          </Button>
        )}
        <Button type="submit" disabled={busy}>{tc('save')}</Button>
      </div>
    </form>
  );
}
