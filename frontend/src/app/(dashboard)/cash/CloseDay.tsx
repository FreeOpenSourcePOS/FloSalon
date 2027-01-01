'use client';

import axios from 'axios';
import type { CurrentDay } from '@shared/cash-day';
import { useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useMethodName } from '@/components/tickets/useMethodName';
import { isUncounted } from './Report';

/** The count. A difference shows only once something is typed, and needs a reason. */
export function CloseDay({ day, onDone, onChanged }: {
  day: NonNullable<CurrentDay['day']>; onDone: () => void; onChanged: () => Promise<void>;
}) {
  const t = useTranslations('cash');
  const tr = useTranslations('receipt');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { money, moneyStep, roundMoney } = useFormat();
  const methodName = useMethodName();
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [left, setLeft] = useState(String(day.report.opening_float));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const differenceOf = (method: string, expected: number) =>
    (counted[method] ?? '') === '' ? null : roundMoney(Number(counted[method]) - expected);
  const differs = day.report.methods.some((row) => differenceOf(row.method, row.expected));
  const cash = counted.cash ?? '';
  const remove = cash === '' || left === '' ? null : roundMoney(Number(cash) - Number(left));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (remove !== null && remove < 0) return;
    setBusy(true);
    // A correction can take a method off the day after it was counted.
    const listed = Object.fromEntries(day.report.methods.map((row) => [row.method, counted[row.method]]));
    try {
      await api.post(`/cash/${day.id}/close`, { version: day.version, counted: listed, left_in_drawer: left, reason });
      toast.success(tc('done'));
      onDone();
      return;
    } catch (err) {
      const status = axios.isAxiosError(err) ? err.response?.status : 0;
      // 409: payments or the day changed meanwhile. reason_needed: a payment arrived after the count.
      const reasonNeeded = axios.isAxiosError(err) && err.response?.data?.code === 'reason_needed';
      toast.error(status === 409 || reasonNeeded ? t('changedMeanwhile') : apiError(err, tc('saveFailed')));
      await onChanged();
    }
    setBusy(false);
  }

  return (
    <form onSubmit={save} className="space-y-4">
      {day.report.methods.filter((row) => row.method.startsWith('prepaid_')).map((row) => (
        <p key={row.method} className="flex justify-between gap-3 text-sm">
          {methodName(row.method)}<span className="tabular-nums"><bdi>{money(row.expected)}</bdi></span>
        </p>
      ))}
      {day.report.methods.filter((row) => !isUncounted(row.method)).map((row, index) => {
        const difference = differenceOf(row.method, row.expected);
        const isCash = row.method === 'cash';
        return (
          <Field
            key={row.method}
            label={`${methodName(row.method)} · ${tr('dayExpected')} ${money(row.expected)}`}
            htmlFor={`count_${row.method}`}
            hint={isCash ? undefined : t('leaveEmpty')}
          >
            <div className="flex items-center gap-3">
              <Input
                id={`count_${row.method}`} type="number" inputMode="decimal" min={0} step={moneyStep} required={isCash} autoFocus={index === 0}
                placeholder={tr('dayCounted')} className="text-end tabular-nums" value={counted[row.method] ?? ''}
                onChange={(e) => setCounted({ ...counted, [row.method]: e.target.value })}
              />
              <span className="w-32 shrink-0 text-end" role="status">
                {difference !== null && (difference === 0
                  ? <Badge tone="success">{t('matched')}</Badge>
                  : <Badge tone="warning"><bdi>{difference > 0 ? '+' : ''}{money(difference)}</bdi></Badge>)}
              </span>
            </div>
          </Field>
        );
      })}
      {differs && (
        <Field label={tr('dayReason')} htmlFor="close_reason" hint={t('reasonHint')}>
          <Input id="close_reason" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      )}
      <Field label={tr('dayLeft')} htmlFor="close_left">
        <Input
          id="close_left" type="number" inputMode="decimal" min={0} step={moneyStep} required value={left}
          onChange={(e) => setLeft(e.target.value)} problem={remove !== null && remove < 0 ? t('leftMore') : undefined} early
        />
      </Field>
      {remove !== null && remove >= 0 && (
        <p className="flex justify-between gap-3 font-semibold" role="status">
          {tr('dayRemove')}<span className="tabular-nums"><bdi>{money(remove)}</bdi></span>
        </p>
      )}
      <Button type="submit" className="w-full" disabled={busy}>{t('closeDay')}</Button>
    </form>
  );
}
