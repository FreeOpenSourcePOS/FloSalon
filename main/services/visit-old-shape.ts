/**
 * The request of the old appointment screen: one person, a list of services and one length, with no `lines`
 * or `version`. Turned into lines here, so that the rest of booking knows only lines.
 */
import { getDatabase } from '../db';
import { fail } from './visit-errors';
import { readMinutes, readService, termsFor, type LineInput, type StoredLine } from './visit-plan';
import type { VisitRow } from './visit-read';

export const isOldShape = (body: any) => body.lines === undefined && body.version === undefined;

/** One person, one service after another from the visit's start, and no other timing. */
function isPlain(row: VisitRow, lines: StoredLine[]): boolean {
  let next = Date.parse(row.starts_at);
  return lines.every((line) => {
    const plain = line.staff_id === lines[0].staff_id && !line.processing && !line.finishing && !line.cleanup
      && line.starts_at !== null && Date.parse(line.starts_at) === next;
    next += line.duration * 60_000;
    return plain;
  });
}

/** The old shape as lines, or null when it leaves the lines as they are. */
export function oldLines(body: any, row: VisitRow | undefined, saved: StoredLine[]): LineInput[] | null {
  const sent = ['service_ids', 'staff_id', 'starts_at', 'duration_minutes'].some((key) => body[key] !== undefined);
  if (row && !sent) return null;
  // Writing it back as one person's row of services would lose the rest.
  if (row && !isPlain(row, saved)) {
    fail('This appointment has several people or special timing, so it cannot be changed here', 409);
  }
  const current = saved[0]?.staff_id ?? null;
  const staffId = body.staff_id === undefined ? current : body.staff_id;
  if (staffId !== current || !row) {
    const found = typeof staffId === 'string'
      && getDatabase().prepare('SELECT 1 FROM staff WHERE id = ? AND left_on IS NULL').get(staffId);
    if (!found) fail('Choose an active staff member');
  }
  const ids = body.service_ids ?? saved.map((line) => line.service_id);
  if (!Array.isArray(ids) || !ids.length) return fail('At least one service is required');

  const left = [...saved];
  const services = ids.map((serviceId: unknown) => {
    const kept = left.findIndex((line) => line.service_id === serviceId);
    if (kept >= 0) {
      const [line] = left.splice(kept, 1);
      return { id: line.id, service_id: serviceId, minutes: line.service_minutes };
    }
    return { id: undefined, service_id: serviceId, minutes: termsFor(staffId, readService(serviceId)).minutes };
  });
  const total: number = body.duration_minutes !== undefined ? readMinutes(body.duration_minutes, 1)
    : body.service_ids === undefined && row ? row.duration_minutes
      : services.reduce((sum, service) => sum + service.minutes, 0);
  // Together they fill the length asked for: the last takes extra minutes, a shorter one cuts from the end.
  let used = 0;
  return services.map(({ id, service_id, minutes }, index) => {
    const rest = Math.max(0, total - used);
    const duration = index === services.length - 1 ? rest : Math.min(minutes, rest);
    used += duration;
    return { id, service_id, staff_id: staffId, duration, after_previous: true };
  });
}
