import type { AppointmentStatus } from '@shared/appointments';
import type { Tone } from '@/components/ui/badge';

export const STATUS_TONES: Record<AppointmentStatus, Tone> = {
  booked: 'accent',
  arrived: 'warning',
  completed: 'success',
  cancelled: 'neutral',
  no_show: 'danger',
};
