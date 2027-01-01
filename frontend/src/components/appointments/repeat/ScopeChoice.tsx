'use client';

/** This appointment alone, or the later ones of its series too. */
import { useId } from 'react';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';

export function ScopeChoice({ legend, later, value, onChange, laterOff }: {
  legend: string;
  /** How many later ones there are. */
  later: number;
  value: boolean;
  onChange: (forLater: boolean) => void;
  laterOff?: boolean;
}) {
  const t = useTranslations('repeat');
  const { number } = useFormat();
  const name = useId();
  const options = [[false, t('thisOne')], [true, t('thisAndLater', { count: number(later) })]] as const;
  return (
    <fieldset className="space-y-1.5 rounded-xl border border-border px-3 py-2.5 text-sm">
      <legend className="px-1 font-medium">{legend}</legend>
      {options.map(([option, label]) => (
        <label key={String(option)} className="flex items-start gap-2 has-disabled:opacity-50">
          <input
            type="radio" name={name} checked={value === option} disabled={option && laterOff}
            onChange={() => onChange(option)} className="mt-0.5 size-4 shrink-0 accent-primary"
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}
