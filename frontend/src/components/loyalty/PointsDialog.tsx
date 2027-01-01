'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Customer } from '@/lib/types';
import { useCan } from '@/store/auth';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Skeleton } from '@/components/ui/skeleton';

interface Wallet {
  balance: number;
  worth: number;
  next_expiry: { points: number; at: string } | null;
  transactions: {
    id: number; points: number; created_at: string; bill_number: string | null; description: string | null;
    reason: 'earn' | 'redeem' | 'expire' | 'take_back' | 'give_back' | 'adjust' | 'opening' | null;
  }[];
}

/** A client's points: what they have, what happened, and for those who may, a change by hand. */
export function PointsDialog({ customer, onClose, onChanged }: { customer: Customer | null; onClose: () => void; onChanged: () => unknown }) {
  const t = useTranslations('loyalty');
  return (
    <Modal open={!!customer} onClose={onClose} title={customer ? t('title', { name: customer.name }) : ''}>
      {customer && <Points key={customer.id} id={customer.id} onChanged={onChanged} />}
    </Modal>
  );
}

function Points({ id, onChanged }: { id: string; onChanged: () => unknown }) {
  const t = useTranslations('loyalty');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const apiError = useApiError();
  const { money, number, date } = useFormat();
  const canChange = useCan('payments.correct');
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [failed, setFailed] = useState(false);
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get(`/customers/${id}/wallet`);
      setWallet(data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function change(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const { data } = await api.post(`/customers/${id}/points`, { points: Number(points), reason });
      setWallet(data);
      setPoints('');
      setReason('');
      toast.success(t('changed'));
      onChanged();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function check() {
    setBusy(true);
    try {
      const { data } = await api.post(`/customers/${id}/points/check`);
      toast.success(data.was === data.balance ? t('checkOk') : t('checkFixed', { was: number(data.was), balance: number(data.balance) }));
      await load();
      onChanged();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
      </p>
    );
  }
  if (!wallet) return <Skeleton className="h-48 rounded-xl" />;

  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-accent p-4 text-accent-foreground">
        <p className="text-2xl font-bold tabular-nums">{number(wallet.balance)}</p>
        <p className="text-sm tabular-nums">{t('worth', { amount: money(wallet.worth) })}</p>
        {wallet.next_expiry && (
          <p className="text-sm tabular-nums">{t('nextExpiry', { points: number(wallet.next_expiry.points), date: date(wallet.next_expiry.at) })}</p>
        )}
      </div>

      {wallet.transactions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <ul aria-label={t('history')} tabIndex={0} className="max-h-56 divide-y divide-border overflow-y-auto rounded-xl border border-border text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          {wallet.transactions.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-3 px-4 py-2">
              <span className="min-w-0">
                <span className="font-medium">{t(`reason.${row.reason ?? 'opening'}`)}</span>
                <span className="block break-words text-xs text-muted-foreground">
                  <bdi>{date(row.created_at)}</bdi>
                  {row.bill_number && <> · <bdi>{row.bill_number}</bdi></>}
                  {row.reason === 'adjust' && row.description && <> · <bdi>{row.description}</bdi></>}
                </span>
              </span>
              <bdi dir="ltr" className="font-semibold tabular-nums">{row.points > 0 ? '+' : ''}{number(row.points)}</bdi>
            </li>
          ))}
        </ul>
      )}

      {canChange && (
        <form onSubmit={change} className="space-y-3 border-t border-border pt-4">
          <Field label={t('changeBy')} htmlFor="points_change" hint={t('changeHint')}>
            <Input id="points_change" type="number" dir="ltr" step="1" required value={points} onChange={(e) => setPoints(e.target.value)}
              min={-wallet.balance > 0 ? 0 : -wallet.balance} max={1_000_000}
              problem={points !== '' && Number(points) === 0 ? t('notZero') : undefined} />
          </Field>
          <Field label={tp('reason')} htmlFor="points_reason">
            <Input id="points_reason" value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={200} />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="flex-1" disabled={busy} onClick={() => void check()}>{t('check')}</Button>
            <Button type="submit" className="flex-1" disabled={busy}>{tc('save')}</Button>
          </div>
        </form>
      )}
    </div>
  );
}
