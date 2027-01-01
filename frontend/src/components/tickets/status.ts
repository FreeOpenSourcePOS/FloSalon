import type { Order } from '@/lib/types';
import type { Tone } from '@/components/ui/badge';

export const TICKET_TONES: Record<Order['status'], Tone> = {
  pending: 'warning',
  'in-service': 'accent',
  completed: 'success',
  cancelled: 'danger',
};

/** The text under `orders` for a ticket whose money was given back. */
export const REFUND_LABELS = { full: 'refunded', part: 'partlyRefunded' } as const;
