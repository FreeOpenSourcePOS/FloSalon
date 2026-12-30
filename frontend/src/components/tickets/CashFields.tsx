'use client';

import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

/** Cash handed over and the change to give back. Only the bill amount is recorded as paid. */
export function CashFields({ id, due, value, onChange }: { id: string; due: number; value: string; onChange: (value: string) => void }) {
  const t = useTranslations('payment');
  const { money, moneyStep, roundMoney } = useFormat();
  const change = roundMoney(Number(value) - due);
  return (
    <div className="flex items-end gap-3">
      <Field label={t('cashReceived')} htmlFor={id} className="flex-1">
        <Input id={id} type="number" min={0} step={moneyStep} value={value} onChange={(e) => onChange(e.target.value)} />
      </Field>
      {value !== '' && (
        <p className={`flex-1 pb-1.5 text-sm font-medium ${change < 0 ? 'text-[var(--destructive)]' : ''}`} role="status">
          {change < 0 ? t('stillDue', { amount: money(-change) }) : t('change', { amount: money(change) })}
        </p>
      )}
    </div>
  );
}
