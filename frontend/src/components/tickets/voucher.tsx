'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { PrepaidHolding } from '@shared/prepaid-types';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useSellError } from '@/components/tickets/useSellError';

/** Paying with a gift voucher: the code, what is left on it, and how much of `due` it pays. */
export function useVoucher(due: number) {
  const tc = useTranslations('common');
  const sellError = useSellError();
  const { roundMoney } = useFormat();
  const [code, setCode] = useState('');
  const [found, setFound] = useState<PrepaidHolding | null>(null);
  /** Empty: as much as it can pay. */
  const [typed, setTyped] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const balance = found?.balance.amount ?? 0;
  const refusal = !found ? undefined
    : found.status === 'replaced' ? 'replaced' as const
      : found.status !== 'active' ? 'not_active' as const
        : found.expired ? 'expired' as const
          : balance <= 0 ? 'not_enough' as const : undefined;
  const max = roundMoney(Math.max(0, Math.min(balance, due)));
  const amount = found && !refusal ? (typed === '' ? max : Number(typed)) : 0;

  async function check() {
    if (!code.trim()) return;
    setBusy(true);
    setProblem('');
    try {
      const { data } = await api.post('/prepaid/lookup', { code });
      setFound(data.holding);
    } catch (err) {
      setFound(null);
      setProblem(sellError(err, tc('loadFailed')));
    } finally {
      setBusy(false);
    }
  }

  function clear(next: string) {
    setCode(next);
    setFound(null);
    setProblem('');
    setTyped('');
  }

  return {
    code, found, typed, setTyped, problem, busy, refusal, max, amount, check,
    ready: amount > 0 && amount <= max,
    left: amount > 0 && amount <= max ? roundMoney(due - amount) : 0,
    setCode: clear,
    reset: () => clear(''),
    /** What is left on it may have changed. */
    refresh() { if (found) void check(); },
  };
}

export function VoucherField({ id, state }: { id: string; state: ReturnType<typeof useVoucher> }) {
  const t = useTranslations('sell');
  const { money, date, moneyStep } = useFormat();
  const { found, refusal } = state;
  const wrong = state.problem || (refusal ? t(`errors.${refusal}`) : '');
  // Where the panel is short, what was found would open below the fold.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (found) box.current?.scrollIntoView({ block: 'nearest' }); }, [found]);
  return (
    <div ref={box} className="scroll-mb-20 space-y-2 rounded-xl border border-border p-3">
      <Field label={t('voucherCode')} htmlFor={`${id}_code`}>
        <div className="flex gap-2">
          <Input
            id={`${id}_code`} value={state.code} autoFocus autoComplete="off" spellCheck={false} maxLength={20} dir="ltr"
            className="font-mono uppercase" onChange={(e) => state.setCode(e.target.value)}
            // A scanner ends with Enter.
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void state.check(); } }}
          />
          <Button type="button" variant="outline" disabled={state.busy || !state.code.trim()} onClick={() => void state.check()}>{t('check')}</Button>
        </div>
      </Field>
      {wrong && <p role="alert" className="text-xs font-medium text-destructive">{wrong}</p>}
      {found && !refusal && (
        <>
          <p role="status" className="rounded-lg bg-accent px-3 py-2 text-sm font-medium tabular-nums text-accent-foreground">
            {found.ends_on
              ? t('balanceUntil', { amount: money(found.balance.amount), date: date(found.ends_on) })
              : t('balance', { amount: money(found.balance.amount) })}
          </p>
          <Field label={t('voucherAmount')} htmlFor={`${id}_amount`}>
            <Input
              id={`${id}_amount`} type="number" inputMode="decimal" min={moneyStep} max={state.max} step={moneyStep}
              className="text-end tabular-nums" value={state.typed === '' ? String(state.max) : state.typed}
              onChange={(e) => state.setTyped(e.target.value)}
            />
          </Field>
          {state.left > 0 && <p role="status" className="text-sm font-semibold tabular-nums">{t('leftAfterVoucher', { amount: money(state.left) })}</p>}
        </>
      )}
    </div>
  );
}
