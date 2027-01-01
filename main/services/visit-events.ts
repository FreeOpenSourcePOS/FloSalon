/** The history of a visit (`visit_events`): what changed, with the visit before and after. */
import { randomUUID } from 'node:crypto';
import { getDatabase, now } from '../db';
import { PEOPLE } from './staff';

export type Snapshot = ReturnType<typeof snapshot>;

/** The visit as stored now, or null before it exists. */
export function snapshot(visitId: string) {
  const db = getDatabase();
  const visit = db.prepare(`SELECT customer_id, customer_name, customer_phone, status, starts_at, duration_minutes, notes,
    cancel_reason, order_id, group_id, series_id FROM appointments WHERE id = ?`).get(visitId) as Record<string, unknown> | undefined;
  if (!visit) return null;
  const lines = db.prepare(`SELECT id, product_id AS service_id, name, price, staff_id, requested, resource_id, starts_at,
    duration, processing, finishing, cleanup, status FROM appointment_services WHERE appointment_id = ? ORDER BY sort_order`)
    .all(visitId) as { id: string; staff_id: string | null; resource_id: string | null; status: string }[];
  return { ...visit, lines };
}

/** Call inside the transaction that made the change. */
export function addEvent(
  visitId: string, userId: string | null, type: string,
  detail: { reason?: string | null; data?: Record<string, unknown> } = {},
): void {
  getDatabase().prepare('INSERT INTO visit_events (id, appointment_id, at, user_id, type, reason, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), visitId, now(), userId, type, detail.reason ?? null, JSON.stringify(detail.data ?? {}));
}

const namesOf = (sql: string) =>
  new Map((getDatabase().prepare(sql).all() as { id: string; name: string }[]).map((row) => [row.id, row.name]));

/** Oldest first, with the names of the people and resources they mention. */
export function listEvents(visitId: string) {
  const db = getDatabase();
  const people = namesOf(`SELECT id, name FROM ${PEOPLE} people`);
  const resources = namesOf('SELECT id, name FROM resources');
  const staffName = (id: unknown) => people.get(id as string) ?? null;
  const named = (state: any) => state && {
    ...state,
    lines: state.lines.map((line: any) => ({
      ...line, staff_name: staffName(line.staff_id), resource_name: resources.get(line.resource_id) ?? null,
    })),
  };
  const rows = db.prepare('SELECT id, at, user_id, type, reason, data FROM visit_events WHERE appointment_id = ? ORDER BY at, rowid')
    .all(visitId) as { id: string; at: string; user_id: string | null; type: string; reason: string | null; data: string | null }[];
  return rows.map((row) => {
    const data = JSON.parse(row.data || '{}');
    if (data.before) data.before = named(data.before);
    if (data.after) data.after = named(data.after);
    // A move to another person, written when someone leaves the salon.
    if (data.line) Object.assign(data, { from_name: staffName(data.from), to_name: staffName(data.to) });
    return { ...row, data, user_name: staffName(row.user_id) };
  });
}
