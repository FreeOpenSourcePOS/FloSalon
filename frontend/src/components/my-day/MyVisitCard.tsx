'use client';

import { Check, ChevronDown, Phone } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { STATUS_ICONS, STATUS_TONES, stageKey } from '@/components/appointments/status';
import { AlertNote } from '@/components/clients/ClientAlerts';
import { FormulaItem } from '@/components/clients/FormulaItem';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useFormat } from '@/hooks/useFormat';
import { toE164 } from '@/lib/phone';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import type { Step } from './day';
import type { MyVisit } from './useMyDay';

const STEP_WORDS = { arrived: ['board', 'arrived'], start: ['calendar', 'start'], done: ['common', 'done'] } as const;

/**
 * One visit. The one being served or next is `large`: its notes, formula and button are always out; on the
 * others a tap brings them out.
 */
export function MyVisitCard({ visit, step, label, large, busy, onStep }: {
  visit: MyVisit;
  step: Step | null;
  /** "Now" or "Next", over the large card. */
  label?: string;
  large?: boolean;
  busy: boolean;
  onStep: (step: Step) => void;
}) {
  const t = useTranslations('calendar');
  const tc = useTranslations('common');
  const tp = useTranslations('pay');
  const words = { board: useTranslations('board'), calendar: t, common: tc };
  const { time, number } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const status = visit.visit_status;
  const StatusIcon = STATUS_ICONS[status];
  const phone = toE164(visit.customer_phone || '', country);
  const shown = large || open;

  const notes = (visit.notes || visit.customer_notes) && (
    <div className="space-y-2 text-sm">
      {visit.customer_notes && <p className="whitespace-pre-wrap break-words rounded-xl bg-amber-100 px-3 py-2 text-amber-900 dark:bg-amber-950 dark:text-amber-200">{visit.customer_notes}</p>}
      {visit.notes && <p className="whitespace-pre-wrap break-words rounded-xl bg-secondary px-3 py-2">{visit.notes}</p>}
    </div>
  );

  let button: { text: string; name: string } | null = null;
  if (step) {
    const [area, key] = STEP_WORDS[step.kind];
    const text = (words[area] as (id: string) => string)(key);
    button = { text, name: step.kind === 'arrived' ? visit.customer_name : step.line.name };
  }

  return (
    <Card className={cn('flex flex-col gap-3 p-3', large && 'border-2 border-primary p-4')}>
      {label && <p className="text-sm font-semibold text-muted-foreground">{label}</p>}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full items-start gap-2 rounded-lg text-start outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-base font-medium tabular-nums text-muted-foreground">
            <bdi>{time(visit.starts_at)} – {time(visit.ends_at)}</bdi>
            {visit.token !== null && <bdi className="ms-2">#{number(visit.token)}</bdi>}
          </span>
          <span className={cn('block break-words font-semibold', large ? 'text-2xl' : 'text-lg')}><bdi>{visit.customer_name}</bdi></span>
        </span>
        <Badge tone={STATUS_TONES[status]}><StatusIcon aria-hidden="true" className="size-3" /> {t(stageKey(status))}</Badge>
        <ChevronDown aria-hidden="true" className={cn('mt-0.5 size-5 shrink-0 text-muted-foreground', open && 'rotate-180')} />
        <span className="sr-only">{tp('details')}</span>
      </button>

      <ul className="space-y-1 text-base">
        {visit.lines.map((line) => (
          <li key={line.id} className="flex items-start gap-2">
            <span className="min-w-0 flex-1 break-words"><bdi>{line.name}</bdi> · <bdi className="text-muted-foreground">{tc('minutes', { count: number(line.duration + line.processing + line.finishing) })}</bdi></span>
            {line.status === 'done' && <span className="inline-flex items-center gap-1 text-sm text-muted-foreground"><Check aria-hidden="true" className="size-4" />{tc('done')}</span>}
            {line.status === 'in_progress' && <Badge tone="success">{t('line.in_progress')}</Badge>}
          </li>
        ))}
      </ul>

      <AlertNote alert={visit.client_alert ?? null} patchTests={visit.patch_warnings ?? []} />
      {large && notes}

      <div id={detailsId} className="space-y-3 empty:hidden">
        {!large && open && notes}
        {shown && visit.last_formula && <FormulaItem formula={visit.last_formula} onChanged={() => {}} readOnly />}
        {open && phone && (
          <a href={`tel:${phone}`} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 text-base font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <Phone aria-hidden="true" className="size-4 shrink-0" /> {t('call')} <bdi dir="ltr">{visit.customer_phone}</bdi>
          </a>
        )}
      </div>

      {shown && step && button && (
        <Button size="xl" className="w-full" disabled={busy} aria-label={`${button.text}: ${button.name}`} onClick={() => onStep(step)}>{button.text}</Button>
      )}
    </Card>
  );
}
