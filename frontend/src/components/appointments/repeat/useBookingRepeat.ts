/** What the booking form needs to know about a series, new or saved. */
import { useState } from 'react';
import type { Visit } from '@/lib/types';
import type { FormState } from '../formState';
import type { Schedule } from '../model';
import { usePattern } from './usePattern';
import { useSeries } from './useSeries';

/** Later ones keep their client, so another one can only be set for this one. */
function clientChanged(client: FormState['client'], visit: Visit): boolean {
  if (client.id !== (visit.customer_id ?? null)) return true;
  return !client.id
    && (client.name.trim() !== visit.customer_name || client.phone.trim() !== (visit.customer_phone ?? ''));
}

/** `read` is what the check reads of the form, or null while it is not ready. */
export function useBookingRepeat({ schedule, state, saved, fresh, read }: {
  schedule: Schedule;
  state: FormState;
  /** The visit being changed. */
  saved?: Visit;
  /** A new booking that joins no group. */
  fresh: boolean;
  read: object | null;
}) {
  const [on, setOn] = useState(false);
  const [forLater, setForLater] = useState(false);
  const pattern = usePattern(schedule);
  const repeating = fresh && on;
  const later = saved?.series?.later ?? 0;
  const otherClient = later > 0 && clientChanged(state.client, saved!);
  const following = later > 0 && forLater && !otherClient;
  const { last, beyond } = repeating ? pattern.reach(state.date) : { last: undefined, beyond: false };
  const series = useSeries(!read ? null
    : following ? { id: saved!.id, booking: read, following: {} }
      : repeating && pattern.rule && !beyond ? { booking: read, repeat: pattern.rule } : null);
  // Nothing of a series is saved before every date that clashes has a choice.
  const unsettled = (repeating && (!pattern.rule || beyond)) || (!!read && (repeating || following) && !series.ready);

  return {
    on, setOn, setForLater, pattern, series, later, otherClient, repeating, following, last, beyond, unsettled,
    /** What to save besides the booking. */
    request: {
      ...(repeating && pattern.rule ? { repeat: { ...pattern.rule, ...series.chosen } } : {}),
      ...(following ? { following: series.chosen } : {}),
    },
  };
}

export type BookingRepeat = ReturnType<typeof useBookingRepeat>;
