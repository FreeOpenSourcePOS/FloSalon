/** The ways a booking is refused, shared by the files that make one. */
import type { Clash, ClashType } from '../../shared/scheduling-types';
import { OrderInputError } from './order-totals';

export const fail = (message: string, status = 400): never => { throw new OrderInputError(message, status); };

/** A clash with the place its line has in the request, since the screen has no id for a new line. */
export type PlacedClash = Clash & { index: number };

const MESSAGES: Record<ClashType, string> = {
  staff_busy: 'This staff member already has an appointment at this time',
  cleanup_only: 'This runs into the clean-up time of another appointment',
  outside_hours: 'This is outside working hours',
  on_break: 'This falls in a break',
  client_busy: 'This client already has an appointment at this time',
  blocked_time: 'This time is blocked',
  staff_on_leave: 'This staff member is on leave',
  salon_closed: 'The salon is closed then',
  resource_full: 'The room, chair or machine is taken at this time',
  resource_out_of_use: 'The room, chair or machine is out of use',
  service_not_offered: 'This staff member does not do this service',
  staff_unavailable: 'This staff member cannot be booked',
  time_skipped: 'This time is skipped when the clocks change',
  visit_locked: 'This appointment can no longer be changed',
};

/** Answered as 409 with `code`, so that the screen can offer what is possible. */
export class BookingError extends Error {
  constructor(readonly body: Record<string, unknown>, message: string, readonly status = 409) {
    super(message);
  }
}

export const clashError = (clashes: PlacedClash[]) =>
  new BookingError({ code: 'clash', clashes }, MESSAGES[clashes[0].type]);
