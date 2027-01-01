'use client';

import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** A tip taken with a payment. It is not part of the bill. Laid out like the cash field beside it. */
export function TipField({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const t = useTranslations('pay');
  const { moneyStep } = useFormat();
  return (
    <div className="flex items-center justify-between gap-3">
      <Label htmlFor={id} className="mb-0">{t('tip')}</Label>
      <Input id={id} type="number" inputMode="decimal" min={0} step={moneyStep} value={value} onChange={(e) => onChange(e.target.value)}
        className="w-32 text-end tabular-nums" />
    </div>
  );
}
