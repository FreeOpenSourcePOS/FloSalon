'use client';

import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * Cash handed over and the change to give back. Only the bill amount is recorded as paid. A tip field would add
 * to `due`, and be sent as `tip` with the cash as `amount`: the API settles the bill first, then the tip.
 */
export function CashFields({ id, due, value, onChange }: { id: string; due: number; value: string; onChange: (value: string) => void }) {
  const t = useTranslations('payment');
  const { money, moneyStep, roundMoney } = useFormat();
  const change = roundMoney(Number(value) - due);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={id} className="mb-0">{t('cashReceived')}</Label>
        <Input id={id} type="number" min={0} step={moneyStep} value={value} onChange={(e) => onChange(e.target.value)} className="w-32 text-end tabular-nums" />
      </div>
      {value !== '' && (
        <p className={`text-end text-sm font-semibold tabular-nums ${change < 0 ? 'text-destructive' : ''}`} role="status">
          {change < 0 ? t('stillDue', { amount: money(-change) }) : t('change', { amount: money(change) })}
        </p>
      )}
    </div>
  );
}
