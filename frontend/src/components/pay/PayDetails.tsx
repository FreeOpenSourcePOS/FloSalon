'use client';

import type { Payout } from '@shared/money-types';
import type { PayDetails as Details } from '@shared/pay';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import { useMethodName } from '@/components/tickets/useMethodName';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

/** What one person earned and was paid. `path` is `/pay/mine` or `/pay/<id>`. */
export function PayDetails({ path, from, to, staffId }: { path: string; from: string; to: string; staffId?: string }) {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const { money, date, number } = useFormat();
  const methodName = useMethodName();
  // Only the owner changes anything, and never their own view of "My pay".
  const canManage = useCan('pay.manage') && !!staffId;
  const [data, setData] = useState<Details | null>(null);
  const [failed, setFailed] = useState(false);
  const [adjusting, setAdjusting] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data: details } = await api.get<Details>(path, { params: { from, to } });
      setData(details);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [path, from, to]);
  useEffect(() => { void load(); }, [load]);
  useLive(['tickets', 'cash'], () => void load());

  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
      </p>
    );
  }
  if (!data) return <Skeleton className="h-64 rounded-2xl" />;

  const rule = (line: Details['lines'][number]) => {
    if (line.rule_value === null) return t('noRule');
    return line.rule_kind === 'percent' ? `${number(line.rule_value)}%` : t('each', { amount: money(line.rule_value) });
  };
  const paid = (isPaid: boolean) => isPaid && <Badge tone="success">{t('paid')}</Badge>;

  return (
    <div className="space-y-5 text-sm">
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-secondary p-4 sm:grid-cols-4">
        {([['commission', data.due.commission], ['tips', data.due.tips], ['adjustments', data.due.adjustments], ['due', data.due.total]] as const)
          .map(([key, amount]) => (
            <div key={key}>
              <dt className="text-xs text-muted-foreground">{t(key)}</dt>
              <dd className="text-lg font-bold tabular-nums"><bdi>{money(amount)}</bdi></dd>
            </div>
          ))}
      </dl>

      <Block title={t('work')} empty={!data.lines.length && t('nothing')}>
        <Table head={[t('date'), t('bill'), t('service'), t('share'), t('base'), t('rule'), t('commission'), '']}>
          {data.lines.map((line) => (
            <tr key={line.id}>
              <td className="whitespace-nowrap"><bdi>{date(line.business_date)}</bdi></td>
              <td className="whitespace-nowrap"><bdi>{line.bill_number}</bdi></td>
              <td>{line.item_name}{line.refund && <Badge tone="warning" className="ms-2">{t('refund')}</Badge>}</td>
              <td className="tabular-nums">{number(line.share)}%</td>
              <td className="tabular-nums"><bdi>{money(line.base)}</bdi></td>
              <td className="whitespace-nowrap">{rule(line)}</td>
              <td className="font-semibold tabular-nums"><bdi>{money(line.amount)}</bdi></td>
              <td>{paid(line.paid)}</td>
            </tr>
          ))}
        </Table>
      </Block>

      {data.tips.length > 0 && (
        <Block title={t('tips')}>
          <Table head={[t('date'), t('bill'), t('method'), t('amount'), '']}>
            {data.tips.map((tip) => (
              <tr key={tip.id}>
                <td className="whitespace-nowrap"><bdi>{date(tip.business_date)}</bdi></td>
                <td className="whitespace-nowrap"><bdi>{tip.bill_number}</bdi></td>
                <td>{methodName(tip.method)}</td>
                <td className="font-semibold tabular-nums"><bdi>{money(tip.amount)}</bdi></td>
                <td>{paid(tip.paid)}</td>
              </tr>
            ))}
          </Table>
        </Block>
      )}

      {(data.adjustments.length > 0 || canManage) && (
        <Block title={t('adjustments')}>
          {data.adjustments.length > 0 && (
            <Table head={[t('date'), t('reason'), t('amount'), '']}>
              {data.adjustments.map((row) => (
                <tr key={row.id}>
                  <td className="whitespace-nowrap"><bdi>{date(row.business_date)}</bdi></td>
                  <td>{row.reason}</td>
                  <td className="font-semibold tabular-nums"><bdi>{money(row.amount)}</bdi></td>
                  <td>{paid(row.paid)}</td>
                </tr>
              ))}
            </Table>
          )}
          {canManage && (adjusting
            ? <AdjustForm staffId={staffId!} onClose={() => setAdjusting(false)} onSaved={async () => { setAdjusting(false); await load(); }} />
            : <Button variant="outline" size="sm" onClick={() => setAdjusting(true)}>{t('addAdjustment')}</Button>)}
        </Block>
      )}

      {data.payouts.length > 0 && (
        <Block title={t('payouts')}>
          <ul className="divide-y divide-border">
            {data.payouts.map((payout) => <PayoutRow key={payout.id} payout={payout} canCancel={canManage} onCancelled={load} />)}
          </ul>
        </Block>
      )}
    </div>
  );
}

function Block({ title, empty, children }: { title: string; empty?: string | false; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="font-semibold">{title}</h3>
      {empty ? <p className="text-muted-foreground">{empty}</p> : children}
    </section>
  );
}

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full [&_td]:py-1.5 [&_td]:pe-3 [&_th]:pe-3 [&_th]:text-start [&_th]:text-xs [&_th]:font-medium [&_th]:text-muted-foreground">
        <thead><tr>{head.map((label, index) => (label ? <th key={index}>{label}</th> : <td key={index} />))}</tr></thead>
        <tbody className="divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}

function PayoutRow({ payout, canCancel, onCancelled }: { payout: Payout; canCancel: boolean; onCancelled: () => Promise<void> }) {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { money, date, dateTime } = useFormat();
  const methodName = useMethodName();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function cancel(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post(`/pay/payouts/${payout.id}/cancel`, { reason });
      toast.success(t('payoutCancelled'));
      await onCancelled();
      setCancelling(false);
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    setBusy(false);
  }

  return (
    <li className="space-y-2 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="font-medium"><bdi>{dateTime(payout.paid_at)}</bdi> · {methodName(payout.method)}</span>
          <span className="block text-xs text-muted-foreground">
            {t('upTo', { date: date(payout.to_date) })}
            {payout.cancelled_at && ` · ${t('cancelled', { reason: payout.cancel_reason ?? '' })}`}
          </span>
        </span>
        <span className={`font-semibold tabular-nums ${payout.cancelled_at ? 'text-muted-foreground line-through' : ''}`}><bdi>{money(payout.total)}</bdi></span>
        {canCancel && !payout.cancelled_at && !cancelling && (
          <Button variant="ghost" size="sm" onClick={() => setCancelling(true)}>{t('cancelPayout')}</Button>
        )}
      </div>
      {cancelling && (
        <form onSubmit={cancel} className="space-y-3">
          <Field label={t('reason')} htmlFor={`cancel_${payout.id}`}>
            <Input id={`cancel_${payout.id}`} required autoFocus maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setCancelling(false)}>{tc('back')}</Button>
            <Button type="submit" variant="destructive" size="sm" disabled={busy}>{t('cancelPayout')}</Button>
          </div>
        </form>
      )}
    </li>
  );
}

function AdjustForm({ staffId, onClose, onSaved }: { staffId: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { moneyStep } = useFormat();
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post('/pay/adjustments', { staff_id: staffId, amount: Number(amount), reason });
      toast.success(tc('saved'));
      await onSaved();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <Field label={t('amount')} htmlFor="adjust_amount" hint={t('minusHint')}>
          <Input id="adjust_amount" type="number" step={moneyStep} required autoFocus value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label={t('reason')} htmlFor="adjust_reason">
          <Input id="adjust_reason" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onClose}>{tc('back')}</Button>
        <Button type="submit" size="sm" disabled={busy || !Number(amount)}>{tc('save')}</Button>
      </div>
    </form>
  );
}
