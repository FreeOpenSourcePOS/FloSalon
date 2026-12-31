import { Armchair, Ban, CalendarCheck, CalendarClock, Check, Scissors, UserX, type LucideIcon } from 'lucide-react';
import { useCallback } from 'react';
import type { VisitStage, VisitStatus } from '@shared/scheduling-types';
import type { Tone } from '@/components/ui/badge';
import { formatDateForTenant } from '@/lib/countries';
import { useAuthStore } from '@/store/auth';

export const STATUS_TONES: Record<VisitStatus, Tone> = {
  booked: 'accent',
  confirmed: 'accent',
  arrived: 'warning',
  in_service: 'success',
  done: 'neutral',
  cancelled: 'neutral',
  no_show: 'neutral',
};

/** A status is always also an icon or a word, never only a colour. */
export const STATUS_ICONS: Record<VisitStatus, LucideIcon> = {
  booked: CalendarClock,
  confirmed: CalendarCheck,
  arrived: Armchair,
  in_service: Scissors,
  done: Check,
  cancelled: Ban,
  no_show: UserX,
};

/** Few colours: green until the client is here, amber while waiting, blue in the chair, grey when over. */
export const STATUS_COLOURS: Record<VisitStatus, string> = {
  booked: 'var(--accent-solid)',
  confirmed: 'var(--accent-solid)',
  arrived: '#b45309',
  in_service: '#2563eb',
  done: 'var(--muted-foreground)',
  cancelled: 'var(--muted-foreground)',
  no_show: 'var(--muted-foreground)',
};

/** The key of the word for a visit: what its bills say once it is done. */
export const stageKey = (status: VisitStatus, stage?: VisitStage) =>
  (stage === 'ready_to_pay' || stage === 'part_paid' || stage === 'paid' ? `stage.${stage}` as const : `status.${status}` as const);

/** These give their time back and are not drawn on the calendar. */
export const isGone = (status: VisitStatus) => status === 'cancelled' || status === 'no_show';

/** Store wall time (`YYYY-MM-DDTHH:MM` or `HH:MM`) in the store's way of writing times. */
export function useWallTime() {
  const country = useAuthStore((state) => state.tenant?.country) || '';
  return useCallback((local: string) => formatDateForTenant(
    new Date(`1970-01-01T${local.slice(-5)}:00Z`), country, 'UTC', undefined, { timeStyle: 'short' },
  ), [country]);
}
