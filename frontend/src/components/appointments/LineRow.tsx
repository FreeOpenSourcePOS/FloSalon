'use client';

/** One service of the open visit, with what can be done to it now. */
import { Trash2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useFormat } from '@/hooks/useFormat';
import type { VisitLine } from '@/lib/types';
import { useWallTime } from './status';

const TONES = { pending: 'neutral', in_progress: 'success', done: 'neutral', removed: 'neutral' } as const;

export function LineRow({ line, onStart, onDone, onUndo, onRemove }: {
  line: VisitLine;
  /** Each is left out when it is not allowed now. */
  onStart?: () => void;
  onDone?: () => void;
  onUndo?: () => void;
  onRemove?: () => void;
}) {
  const t = useTranslations('calendar');
  const tc = useTranslations('common');
  const ts = useTranslations('staff');
  const { money } = useFormat();
  const time = useWallTime();
  return (
    <li className="space-y-1.5 p-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-medium">{line.name}</p>
          <p className="text-muted-foreground">
            {line.local_start && line.ends_at && <><bdi>{time(line.local_start)}</bdi> · </>}
            {tc('minutes', { count: line.duration + line.processing + line.finishing })} · {line.staff_name ?? ts('needsPerson')}
            {line.requested && ` (${t('requested')})`}
            {line.resource_name && ` · ${line.resource_name}`}
          </p>
        </div>
        {line.price !== undefined && <span className="tabular-nums">{money(line.price)}</span>}
        {onRemove && <IconButton icon={Trash2} label={tc('remove')} name={line.name} destructive onClick={onRemove} />}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={TONES[line.status]}>{t(`line.${line.status}`)}</Badge>
        {onStart && <Button size="sm" onClick={onStart}>{t('start')}</Button>}
        {onDone && <Button size="sm" onClick={onDone}>{tc('done')}</Button>}
        {onUndo && <Button size="sm" variant="ghost" onClick={onUndo}>{t('undo')}</Button>}
      </div>
    </li>
  );
}
