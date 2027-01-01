'use client';

import { ADJUST_REASONS, STOCK_LIMITS, type AdjustReason, type AdjustRequest, type StockItem } from '@shared/stock-types';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { namesOf, refusalOf, useAlive, useReasonNames } from './shared';

export function ChangeStockDialog({ product, onClose, onChanged }: {
  product: StockItem; onClose: () => void; onChanged: () => Promise<void>;
}) {
  const t = useTranslations('stock');
  const tc = useTranslations('common');
  const tv = useTranslations('calendar');
  const apiError = useApiError();
  const { number } = useFormat();
  const reasons = useReasonNames();
  const alive = useAlive();
  const [reason, setReason] = useState<AdjustReason>('used');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [refused, setRefused] = useState('');
  const [busy, setBusy] = useState(false);

  /** "Put right" gives what is there now; the others give what went out. */
  const putRight = reason === 'adjust';
  const given = amount === '' ? null : Number(amount);
  const after = given === null ? null : putRight ? given : Math.round((product.quantity - given) * 1000) / 1000;
  const problem = refused
    || (after !== null && after < 0 ? t('onlyLeft', { count: number(product.quantity) }) : undefined)
    || (putRight && after === product.quantity ? t('nothingChanges') : undefined);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (given === null) return;
    const base = { product_id: product.id, reason, note: note.trim() || null };
    const request: AdjustRequest = putRight ? { ...base, quantity: given } : { ...base, change: -given };
    setBusy(true);
    try {
      await api.post('/stock/adjust', request);
      toast.success(t('changed'));
      await onChanged();
      if (alive.current) onClose();
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal) await onChanged();
      if (!alive.current) return;
      if (refusal?.code === 'not_enough') setRefused(t('notEnough', { names: namesOf(refusal) }));
      else toast.error(apiError(error, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={t('changeTitle', { name: product.name })}>
      <form onSubmit={submit} className="space-y-4">
        <Field label={t('whatHappened')} htmlFor="adjust_reason">
          <Select id="adjust_reason" value={reason} onChange={(e) => { setReason(e.target.value as AdjustReason); setRefused(''); }}>
            {ADJUST_REASONS.map((value) => <option key={value} value={value}>{reasons[value]}</option>)}
          </Select>
        </Field>
        <Field label={putRight ? t('rightNumber') : t('howMany')} htmlFor="adjust_amount">
          <Input
            id="adjust_amount" type="number" inputMode="decimal" required step="0.001"
            min={putRight ? 0 : 0.001} max={STOCK_LIMITS.maxQuantity}
            value={amount} problem={problem} early
            onChange={(e) => { setAmount(e.target.value); setRefused(''); }}
          />
        </Field>
        <p className="text-sm font-medium" aria-live="polite">
          {after !== null && after >= 0
            ? t('preview', { now: number(product.quantity), after: number(after) })
            : t('now', { now: number(product.quantity) })}
        </p>
        <Field label={tv('note')} htmlFor="adjust_note">
          <Input id="adjust_note" value={note} maxLength={STOCK_LIMITS.maxNote} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Button type="submit" size="lg" className="w-full" disabled={busy}>{tc('save')}</Button>
      </form>
    </Modal>
  );
}
