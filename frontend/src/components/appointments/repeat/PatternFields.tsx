'use client';

import { useId } from 'react';
import { useTranslations } from 'use-intl';
import { REPEAT_LIMITS } from '@shared/daily-types';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useFormat } from '@/hooks/useFormat';
import type { Pattern } from './usePattern';

export function PatternFields({ pattern, last, beyond }: { pattern: Pattern; last?: string; beyond: boolean }) {
  const t = useTranslations('repeat');
  const { number, fullDate } = useFormat();
  const id = useId();
  const range = (min: number, max: number) => t('range', { min: number(min), max: number(max) });
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('every')} htmlFor={`${id}-weeks`} hint={range(1, REPEAT_LIMITS.maxWeeks)}>
          <Input
            id={`${id}-weeks`} type="number" inputMode="numeric" min={1} max={REPEAT_LIMITS.maxWeeks} required
            value={pattern.weeks} onChange={(event) => pattern.setWeeks(event.target.value)}
          />
        </Field>
        <Field label={t(pattern.added ? 'more' : 'count')} htmlFor={`${id}-count`} hint={range(pattern.limits.min, pattern.limits.max)}>
          <Input
            id={`${id}-count`} type="number" inputMode="numeric" min={pattern.limits.min} max={pattern.limits.max} required
            value={pattern.count} onChange={(event) => pattern.setCount(event.target.value)}
          />
        </Field>
      </div>
      {beyond
        ? <p role="status" className="text-xs font-medium text-destructive">{t('tooFar')}</p>
        : last && <p className="text-xs text-muted-foreground">{t('last', { date: fullDate(last) })}</p>}
    </div>
  );
}
