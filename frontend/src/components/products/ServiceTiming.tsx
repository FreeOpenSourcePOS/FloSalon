'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { cn } from '@/lib/utils';

export interface Timing {
  processing_minutes: string;
  finishing_minutes: string;
  cleanup_minutes: string;
  resource_group: string;
}

/** The parts of a service in the order they happen; processing is when the staff member is free. */
const PARTS = [
  { label: 'activePart', fill: 'bg-primary' },
  { label: 'freePart', fill: 'border border-dashed border-primary bg-primary/10' },
  { label: 'finishingPart', fill: 'bg-primary/60' },
  { label: 'cleanupPart', fill: 'bg-muted-foreground/40' },
] as const;

export function ServiceTiming({ duration, value, onChange }: { duration: string; value: Timing; onChange: (changes: Partial<Timing>) => void }) {
  const t = useTranslations('schedule');
  const tc = useTranslations('common');
  const { number } = useFormat();
  const [groups, setGroups] = useState<string[]>([]);

  useEffect(() => {
    const today = new Date().toISOString().slice(0, 10);
    // Without the list the group can still be kept as it is.
    api.get('/schedule', { params: { from: today, to: today } })
      .then((res) => setGroups([...new Set<string>(res.data.resources.map((row: { group_name: string }) => row.group_name))]))
      .catch(() => {});
  }, []);

  const [active, processing, finishing, cleanup] = [duration, value.processing_minutes, value.finishing_minutes, value.cleanup_minutes]
    .map((text) => Math.max(0, Number(text) || 0));
  const lengths = [active, processing, finishing, cleanup];
  const names = [...new Set([...groups, value.resource_group].filter(Boolean))];
  const minutesField = (key: 'processing_minutes' | 'finishing_minutes' | 'cleanup_minutes', label: string, hint?: string) => (
    <Field label={label} htmlFor={`product_${key}`} hint={hint} className={hint && 'sm:col-span-2'}>
      <Input id={`product_${key}`} type="number" min={0} max={1440} step={1} value={value[key]} placeholder="0"
        onChange={(event) => onChange({ [key]: event.target.value })} />
    </Field>
  );

  return (
    // A field with a mistake must be in view for the form to point at it.
    <details className="rounded-xl border border-border" onInvalidCapture={(event) => { event.currentTarget.open = true; }}>
      <summary className="cursor-pointer rounded-xl px-3.5 py-2.5 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {t('timing')}
      </summary>
      <div className="space-y-3 px-3.5 pb-3.5">
        <div className="grid gap-3 sm:grid-cols-2">
          {minutesField('processing_minutes', t('processing'), t('processingHint'))}
          {minutesField('finishing_minutes', t('finishing'))}
          {minutesField('cleanup_minutes', t('cleanup'))}
        </div>
        {!!names.length && (
          <Field label={t('resourceGroup')} htmlFor="product_resource_group">
            <Select id="product_resource_group" value={value.resource_group} onChange={(event) => onChange({ resource_group: event.target.value })}>
              <option value="">{tc('none')}</option>
              {names.map((name) => <option key={name} value={name}>{name}</option>)}
            </Select>
          </Field>
        )}
        <div aria-hidden="true" className="flex h-3 gap-px overflow-hidden rounded-full">
          {PARTS.map((part, index) => lengths[index] > 0 && <span key={part.label} className={part.fill} style={{ flexGrow: lengths[index], flexBasis: 0 }} />)}
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {PARTS.map((part, index) => lengths[index] > 0 && (
            <li key={part.label} className="flex items-center gap-1.5">
              <span aria-hidden="true" className={cn('size-2.5 rounded-sm', part.fill)} />
              {t(part.label)}: {tc('minutes', { count: number(lengths[index]) })}
            </li>
          ))}
        </ul>
        <p className="text-sm">{t('total', { total: number(active + processing + finishing), free: number(processing) })}</p>
      </div>
    </details>
  );
}
