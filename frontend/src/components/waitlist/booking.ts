/** Between the waitlist and the booking form, and the times a change gave back. */
import type { WaitlistEntry } from '@shared/daily-types';
import { emptyState, newLine, type FormState } from '@/components/appointments/formState';
import { isGone } from '@/components/appointments/status';
import type { Visit } from '@/lib/types';

/** What a new waitlist entry starts with when it comes from the booking form. */
export interface WaitlistDraft {
  client: FormState['client'];
  serviceIds: string[];
  staffId: string | null;
  date: string;
}

export function draftFrom({ client, lines, date }: FormState): WaitlistDraft {
  const staff = new Set(lines.map((line) => line.staff));
  const [only] = staff;
  return { client, date, serviceIds: lines.map((line) => line.service_id), staffId: staff.size === 1 && only !== 'any' ? only || null : null };
}

export const clientOf = (entry: WaitlistEntry): FormState['client'] =>
  ({ id: entry.customer_id, name: entry.customer_name, phone: entry.customer_phone ?? '', notes: null });

/** The booking form filled in for an entry. An empty time is still to be chosen. */
export const stateFor = (entry: WaitlistEntry, date: string, time: string): FormState => ({
  ...emptyState(date, time),
  client: clientOf(entry),
  lines: entry.services.filter((service) => service.available)
    .map((service) => newLine(service.id, service.name, entry.staff_id ?? 'any')),
});

export interface Freed {
  starts_at: string;
  minutes: number;
  staff_id?: string;
}

/** The times the lines of a visit gave back by a cancel, a no-show or a move. A change of person alone is none. */
export function freedTimes(before: Visit, after: Visit): Freed[] {
  const gone = isGone(after.visit_status) && !isGone(before.visit_status);
  return before.lines.flatMap((line) => {
    if (!line.starts_at || !line.ends_at || Date.parse(line.ends_at) <= Date.now()) return [];
    if (!gone) {
      const now = after.lines.find((other) => other.id === line.id);
      if (!now?.starts_at || Date.parse(now.starts_at) === Date.parse(line.starts_at)) return [];
    }
    const minutes = Math.round((Date.parse(line.ends_at) - Date.parse(line.starts_at)) / 60_000);
    if (minutes < 1) return [];
    return [{ starts_at: line.starts_at, minutes: Math.min(minutes, 1440), ...(line.staff_id ? { staff_id: line.staff_id } : {}) }];
  });
}
