'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Bill, Payment } from '@/lib/types';
import { useAuthStore, useCan } from '@/store/auth';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';

type Row = Payment & { stands: boolean };

/** How a bill was paid, with the fix for a wrongly chosen method. */
export function BillPayments({ bill, onChanged }: { bill: Bill; onChanged: () => Promise<unknown> }) {
  const t = useTranslations('payments');
  const tp = useTranslations('payment');
  const tc = useTranslations('common');
  const { money, dateTime } = useFormat();
  const canCorrect = useCan('payments.correct');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [correcting, setCorrecting] = useState<number | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get(`/bills/${bill.id}/payments`);
      setRows(data.payments);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [bill.id]);

  // A new `bill` object means the ticket was fetched again, so its payments may have changed too.
  useEffect(() => {
    void load();
  }, [load, bill]);

  const methodName = (method: string) => {
    if (method === 'cash' || method === 'card' || method === 'wallet') return tp(method);
    if (method === 'upi') return 'UPI';
    return method === 'unknown' ? t('other') : method;
  };

  function close() {
    setCorrecting(null);
    trigger.current?.focus();
  }

  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void load()}>{t('retry')}</Button>
      </p>
    );
  }
  if (!rows) return <Skeleton className="h-9 rounded-xl" />;

  return (
    <ul aria-label={t('received')} className="divide-y divide-border rounded-xl border border-border text-sm">
      {rows.filter((row) => row.stands).map((row) => (
        <li key={row.id} className="space-y-3 px-4 py-2">
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1">
              <span className="font-medium">{methodName(row.method)}</span>
              <span className="block text-xs text-muted-foreground"><bdi>{dateTime(row.at)}</bdi></span>
            </span>
            <span className="text-end tabular-nums">
              {row.amount > 0 && money(row.amount)}
              {row.tip > 0 && <span className="block text-xs text-muted-foreground">{t('tip', { amount: money(row.tip) })}</span>}
            </span>
            {canCorrect && (
              <Button
                variant="ghost"
                size="sm"
                aria-expanded={correcting === row.id}
                aria-label={`${t('correct')}: ${methodName(row.method)} ${money(row.amount + row.tip)}`}
                onClick={(event) => { trigger.current = event.currentTarget; setCorrecting(correcting === row.id ? null : row.id); }}
              >
                {t('correct')}
              </Button>
            )}
          </div>
          {correcting === row.id && (
            <CorrectForm bill={bill} row={row} methodName={methodName} onClose={close} onSaved={async () => { close(); await Promise.all([load(), onChanged()]); }} />
          )}
        </li>
      ))}
    </ul>
  );
}

function CorrectForm({ bill, row, methodName, onClose, onSaved }: {
  bill: Bill; row: Row; methodName: (method: string) => string; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const t = useTranslations('payments');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const country = useAuthStore((state) => state.tenant?.country);
  // Points need a client, and never pay a tip.
  const methods = ['cash', 'card', ...(country === 'IN' ? ['upi'] : []), ...(bill.customer_id && !row.tip ? ['wallet'] : [])]
    .filter((method) => method !== row.method);
  const [choice, setChoice] = useState(methods[0]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // Only a bill not yet paid in full can lose a payment; a paid one is refunded.
  const remove = choice === 'remove';

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post(`/bills/${bill.id}/payments/${row.id}/correct`, { reason, ...(remove ? { remove } : { method: choice }) });
      toast.success(remove ? t('removed') : t('corrected'));
      await onSaved();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3 pb-2">
      <Field label={t('changeTo')}>
        <Segmented
          label={t('changeTo')}
          value={choice}
          onChange={setChoice}
          className="flex w-full"
          options={[
            ...methods.map((method) => ({ value: method, label: methodName(method) })),
            ...(bill.payment_status !== 'paid' ? [{ value: 'remove', label: tc('remove') }] : []),
          ]}
        />
      </Field>
      <Field label={t('reason')} htmlFor={`correct_reason_${row.id}`}>
        <Input id={`correct_reason_${row.id}`} value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={200} autoFocus />
      </Field>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={onClose}>{tc('back')}</Button>
        <Button type="submit" variant={remove ? 'destructive' : 'default'} className="flex-1" disabled={busy}>{tc('save')}</Button>
      </div>
    </form>
  );
}
