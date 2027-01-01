'use client';

/** Saves a drag or a keyboard move, and offers to put it back. */
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { undoEdit, visitEdit, type Change } from '@shared/calendar';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import type { Visit } from '@/lib/types';
import { useCan } from '@/store/auth';
import type { Grid } from './model';
import type { useAct } from './useAct';
import type { Drop } from './useDrag';

export function useMoves(act: ReturnType<typeof useAct>, timezone: string, onMoved: (before: Visit, after: Visit) => void) {
  const t = useTranslations('calendar');
  const canOverride = useCan('appointments.override');

  return function drop(grid: Grid, { item, from, to, start, length, wholeVisit }: Drop) {
    if (act.pending || act.busy) return;
    const source = grid.columns[from];
    const column = grid.columns[to];
    const change: Change = { wholeVisit };
    if (start !== item.start || column.date !== source.date) change.local = column.scale.toLocal(start);
    if (to !== from) {
      if (column.resourceId) change.resourceId = column.resourceId;
      else if (column.staffId) change.staffId = column.staffId;
      else if (item.line.staff_id) return void toast.error(t('cannotUnassign'));
    }
    const grown = length - (item.end - item.start);
    if (grown) change.duration = Math.max(5, item.line.duration + grown);
    const edit = visitEdit(item.visit.lines, item.id, change, timezone);
    if (!edit) return;

    const send = (body: object) => api.put<{ appointment: Visit }>(`/appointments/${item.visit.id}`, body).then((res) => res.data.appointment);
    void act.run(
      (extra) => send({ ...edit, ...extra, version: item.visit.version }),
      (saved) => {
        onMoved(item.visit, saved);
        const back = undoEdit(item.visit.lines, edit, timezone);
        const undo = () => act.run(() => send({
          ...back,
          version: saved.version,
          book_anyway: true,
          // It was there before, so whatever was booked over then may be booked over again.
          ...(canOverride ? { override: { reason: t('undo') } } : {}),
        }), (restored) => onMoved(saved, restored));
        toast((shown) => (
          <span className="flex items-center gap-3">
            {t('moved')}
            {back && <Button size="sm" variant="outline" onClick={() => { toast.dismiss(shown.id); void undo(); }}>{t('undo')}</Button>}
          </span>
        ), { duration: 8000 });
      },
    );
  };
}
