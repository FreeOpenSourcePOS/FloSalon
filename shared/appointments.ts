/** Appointment statuses and what each can change to. Shared by the API and the UI. */
export type AppointmentStatus = 'booked' | 'arrived' | 'completed' | 'cancelled' | 'no_show';

/** A cancelled or missed visit goes back through `booked`, which checks the slot again. */
export const NEXT_STATUS: Record<AppointmentStatus, readonly AppointmentStatus[]> = {
  booked: ['arrived', 'completed', 'no_show', 'cancelled'],
  arrived: ['completed', 'booked', 'cancelled'],
  completed: ['arrived'],
  cancelled: ['booked'],
  no_show: ['booked'],
};

/** What a person without `appointments.manage` may set on their own appointments. */
export const STYLIST_STATUSES: readonly AppointmentStatus[] = ['arrived', 'completed'];

/** These do not occupy the staff member's time. */
export const FREES_THE_SLOT: readonly AppointmentStatus[] = ['cancelled', 'no_show'];
