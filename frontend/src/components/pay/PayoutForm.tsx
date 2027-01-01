'use client';

import { PAYOUT_METHODS, type PayDetails, type PayoutMethod } from '@shared/pay';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { requestId } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { useMethodName } from '@/components/tickets/useMethodName';
import { Button } from '@/components/ui/button';
import { Check, Field } from '@/components/ui/field';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';

/** "Mark as paid": everything unpaid of a person up to the end date goes into one payout. */
export function PayoutForm({ staffId, from, to, onSaved }: { staffId: string; from: string; to: string; onSaved: () => void }) {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const apiError = useApiError();
  const { money, date } = useFormat();
  const methodName = useMethodName();
  const country = useAuthStore((state) => state.tenant?.country);
  const [due, setDue] = useState<PayDetails['due'] | null>(null);
  const [failed, setFailed] = useState(false);
  const [method, setMethod] = useState<PayoutMethod>('cash');
  const [drawer, setDrawer] = useState(true);
  const [busy, setBusy] = useState(false);
  const request = useRef('');

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<PayDetails>(`/pay/${staffId}`, { params: { from, to } });
      setDue(data.due);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [staffId, from, to]);
  useEffect(() => { void load(); }, [load]);

  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
      </p>
    );
  }
  if (!due) return <Skeleton className="h-40 rounded-xl" />;

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      request.current ||= requestId();
      await api.post('/pay/payouts', {
        staff_id: staffId, to, method, from_drawer: method === 'cash' && drawer, client_request_id: request.current,
      });
      toast.success(t('markedPaid'));
      onSaved();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4 text-sm">
      <p className="text-muted-foreground">{t('upTo', { date: date(to) })}</p>
      <dl>
        {([['commission', due.commission], ['tips', due.tips], ['adjustments', due.adjustments], ['due', due.total]] as const).map(([key, amount]) => (
          <div key={key} className={`flex justify-between gap-3 py-1 ${key === 'due' ? 'border-t border-border font-bold' : ''}`}>
            <dt>{t(key)}</dt>
            <dd className="tabular-nums"><bdi>{money(amount)}</bdi></dd>
          </div>
        ))}
      </dl>
      <Field label={t('method')}>
        <Segmented label={t('method')} value={method} onChange={setMethod} className="flex w-full"
          options={PAYOUT_METHODS.filter((value) => value !== 'upi' || country === 'IN').map((value) => ({ value, label: methodName(value) }))} />
      </Field>
      {method === 'cash' && <Check id="payout_drawer" label={t('fromDrawer')} checked={drawer} onChange={setDrawer} />}
      <Button type="submit" className="w-full" disabled={busy || due.total <= 0}>{t('markPaid')}</Button>
    </form>
  );
}
