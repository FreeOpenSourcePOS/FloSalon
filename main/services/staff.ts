/** People of the salon. `staff` is the person; a `users` row with the same id is their sign-in. */
import { randomUUID } from 'node:crypto';
import { checkVisit } from '../../shared/scheduling';
import type { ClashType, ScheduleData, Visit } from '../../shared/scheduling-types';
import { formatStoreLocalDateTime } from '../../shared/business-date';
import { getDatabase, now } from '../db';
import { storeContext } from './store-context';

/**
 * Everyone, to read names from. `is_active` means not left; `sign_in` means they can sign in.
 * Someone who never had a sign-in counts as `stylist`. Use as `FROM ${PEOPLE} people`.
 */
export const PEOPLE = `(
  SELECT s.id, s.name, u.email, s.phone, u.phone_country_code, u.phone AS signin_phone,
    COALESCE(u.role, 'stylist') AS role, s.category_ids, u.pin, s.left_on IS NULL AS is_active,
    COALESCE(u.is_active, 0) AS sign_in, s.does_services, s.job_title, s.colour, s.left_on, s.version,
    COALESCE(u.created_at, s.created_at) AS created_at, COALESCE(u.updated_at, s.updated_at) AS updated_at
  FROM staff s LEFT JOIN users u ON u.id = s.id
  UNION ALL
  SELECT id, name, email, phone, phone_country_code, phone, role, category_ids, pin, is_active,
    is_active, role = 'stylist', NULL, NULL, NULL, 1, created_at, updated_at
  FROM users WHERE id NOT IN (SELECT id FROM staff))`;

/** The person's own price and length for a service; null where the service's own apply. */
export function ownTerms(staffId: unknown, productId: unknown): { price: number | null; duration_minutes: number | null } {
  const own = typeof staffId === 'string' && getDatabase()
    .prepare('SELECT price, duration_minutes FROM staff_services WHERE staff_id = ? AND product_id = ? AND offered = 1')
    .get(staffId, productId) as { price: number | null; duration_minutes: number | null } | undefined;
  return own || { price: null, duration_minutes: null };
}

/** A booked line of someone that is not finished, on today's business date or later. */
export interface UpcomingLine {
  id: string;
  visit_id: string;
  client: string;
  service: string;
  /** Store time, `YYYY-MM-DD HH:MM`; null for a walk-in not begun. */
  local_start: string | null;
  business_date: string;
  order_item_id: number | null;
}

export function upcomingLines(staffId: string): UpcomingLine[] {
  const { timezone, today } = storeContext();
  const rows = getDatabase().prepare(`
    SELECT l.id, a.id AS visit_id, a.customer_name AS client, l.name AS service, l.starts_at, a.business_date, l.order_item_id
    FROM appointment_services l JOIN appointments a ON a.id = l.appointment_id
    WHERE l.staff_id = ? AND l.status IN ('pending', 'in_progress') AND a.status NOT IN ('done', 'cancelled', 'no_show')
      AND a.business_date >= ?
    ORDER BY a.business_date, l.starts_at
  `).all(staffId, today) as (Omit<UpcomingLine, 'local_start'> & { starts_at: string | null })[];
  return rows.map(({ starts_at, ...row }) => ({
    ...row,
    local_start: starts_at ? formatStoreLocalDateTime(new Date(starts_at), timezone).slice(0, 16) : null,
  }));
}

const parseList = (value: string | null) => (value ? JSON.parse(value) : []);

/** What the clash rules read, from yesterday on. Rooms are left out: a change of person does not touch them. */
function scheduleData(): ScheduleData {
  const db = getDatabase();
  const { timezone, businessDayStart, today } = storeContext();
  const all = (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params) as any[];
  const from = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const offered = all('SELECT staff_id, product_id AS service_id, offered FROM staff_services');
  const lines = all(`SELECT l.*, l.product_id AS service_id FROM appointment_services l JOIN appointments a ON a.id = l.appointment_id
    WHERE a.business_date >= ? AND l.status != 'removed' ORDER BY l.sort_order`, from);
  return {
    timezone,
    business_day_start: businessDayStart,
    staff: all('SELECT id, name, does_services, category_ids, left_on FROM staff').map((person) => ({
      ...person,
      does_services: person.does_services === 1,
      category_ids: parseList(person.category_ids),
      services: offered.filter((row) => row.staff_id === person.id).map((row) => ({ service_id: row.service_id, offered: row.offered === 1 })),
    })),
    services: all('SELECT id, category_id FROM products'),
    resources: [],
    opening_hours: all('SELECT * FROM opening_hours').map((row) => ({ ...row, closed: row.closed === 1 })),
    shift_patterns: all('SELECT * FROM shift_patterns').map((row) => ({ ...row, breaks: parseList(row.breaks) })),
    shift_changes: all('SELECT * FROM shift_changes WHERE date >= ?', from).map((row) => ({ ...row, off: row.off === 1, breaks: parseList(row.breaks) })),
    blocks: all('SELECT * FROM time_blocks WHERE ends_at >= ?', `${from}T00:00:00`),
    visits: all("SELECT * FROM appointments WHERE business_date >= ? AND status NOT IN ('cancelled', 'no_show')", from)
      .map((visit): Visit => ({
        ...visit,
        lines: lines.filter((line) => line.appointment_id === visit.id).map((line) => ({ ...line, resource_id: null })),
      })),
  };
}

export interface Move {
  line: UpcomingLine;
  to: string | null;
  /** Why the line cannot go to the chosen person. */
  clashes: ClashType[];
}

/** Where each line would go. A line that would clash for `target` goes to nobody. */
export function planMoves(lines: UpcomingLine[], target: string | null): Move[] {
  if (!target) return lines.map((line) => ({ line, to: null, clashes: [] }));
  const data = scheduleData();
  const at = new Date();
  return lines.map((line) => {
    const visit = data.visits.find((row) => row.id === line.visit_id)!;
    const given = (staffId: string | null): Visit =>
      ({ ...visit, lines: visit.lines.map((row) => (row.id === line.id ? { ...row, staff_id: staffId } : row)) });
    const clashesOf = (staffId: string | null) => checkVisit(given(staffId), data, at).clashes
      .filter((clash) => clash.line === line.id).map((clash) => clash.type);
    // What clashes even with nobody assigned is not the new person's doing.
    const already = new Set(clashesOf(null));
    const clashes = [...new Set(clashesOf(target).filter((type) => !already.has(type)))];
    // Later lines are checked against the ones already given to this person.
    data.visits[data.visits.indexOf(visit)] = given(clashes.length ? null : target);
    return { line, to: clashes.length ? null : target, clashes };
  });
}

/** Call inside a transaction. */
export function applyMoves(moves: Move[], from: string, userId: string): void {
  const db = getDatabase();
  const at = now();
  for (const { line, to } of moves) {
    db.prepare('UPDATE appointment_services SET staff_id = ?, requested = 0 WHERE id = ?').run(to, line.id);
    if (line.order_item_id) db.prepare('UPDATE order_items SET performed_by_user_id = ?, updated_at = ? WHERE id = ?').run(to, at, line.order_item_id);
    db.prepare(`INSERT INTO visit_events (id, appointment_id, at, user_id, type, data) VALUES (?, ?, ?, ?, 'staff_changed', ?)`)
      .run(randomUUID(), line.visit_id, at, userId, JSON.stringify({ line: line.id, from, to }));
  }
  for (const id of new Set(moves.map((move) => move.line.visit_id))) {
    db.prepare('UPDATE appointments SET version = version + 1, updated_at = ? WHERE id = ?').run(at, id);
  }
}
