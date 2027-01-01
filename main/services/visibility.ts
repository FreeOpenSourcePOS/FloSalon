/**
 * What someone without `records.view-all` (a stylist) may read: the tickets and bills they work on or
 * created, and for the customers on those tickets and their own appointments only what the work needs.
 * Name and phone say who is in the chair and let a bill be shared; notes carry allergies and
 * formulas. Contact details beyond that, spending, loyalty and wallet stay with the counter.
 */
import { getDatabase } from '../db';
import { hasPermission } from './authorization';
import type { PresentedVisit } from './visit-read';

export const seesAll = (userId: string): boolean => hasPermission(userId, 'records.view-all');

/** A condition on `orders` (named `table`); bind the user's id to each of its three placeholders. */
export const ownOrder = (table = 'orders') => `(${table}.user_id = ? OR ${table}.stylist_id = ?
  OR EXISTS (SELECT 1 FROM order_items mine WHERE mine.order_id = ${table}.id AND mine.performed_by_user_id = ?))`;

export function canSeeOrder(userId: string, orderId: unknown): boolean {
  return seesAll(userId)
    || !!getDatabase().prepare(`SELECT 1 FROM orders WHERE id = ? AND ${ownOrder()}`).get(orderId, userId, userId, userId);
}

/** A customer on one of their tickets or appointments. */
export function canSeeCustomer(userId: string, customerId: unknown): boolean {
  return seesAll(userId) || !!getDatabase().prepare(`
    SELECT 1 WHERE EXISTS (SELECT 1 FROM orders WHERE customer_id = ? AND ${ownOrder()})
      OR EXISTS (SELECT 1 FROM appointments a JOIN appointment_services l ON l.appointment_id = a.id
        WHERE a.customer_id = ? AND l.staff_id = ? AND l.status != 'removed')
  `).get(customerId, userId, userId, userId, customerId, userId);
}

/** Their own work on a visit: a line of it, or the named line, is theirs. */
export function onVisit(staffId: string, visitId: unknown, lineId?: unknown): boolean {
  return !!getDatabase().prepare(`SELECT 1 FROM appointment_services
    WHERE appointment_id = ? AND staff_id = ? AND status != 'removed' ${lineId === undefined ? '' : 'AND id = ?'}`)
    .get(visitId, staffId, ...(lineId === undefined ? [] : [lineId]));
}

/** What is read from a calendar entry does not say which client card it is. */
export const withoutClient = <T extends { customer_id?: string }>({ customer_id: _id, ...formula }: T) => formula;

/**
 * A visit for someone who reads only their own work: their lines, who the client is and the notes. No
 * prices, bills or history of the client, and nothing about other people's lines. Fields are listed here,
 * so that one added to a visit stays private until it is added on purpose.
 */
export function ownVisit(staffId: string, visit: PresentedVisit) {
  const lines = visit.lines.filter((line) => line.staff_id === staffId).map(({ price: _price, ...line }) => line);
  const starts = lines.flatMap((line) => (line.starts_at ? [line.starts_at] : [])).sort();
  const ends = lines.flatMap((line) => (line.ends_at ? [line.ends_at] : [])).sort();
  const start = starts[0] ?? visit.starts_at;
  const end = ends[ends.length - 1] ?? visit.ends_at;
  const {
    id, customer_name, customer_phone, customer_notes, notes, business_date, visit_status, source, token, arrived_at, version,
    client_alert, last_formula, patch_warnings,
  } = visit;
  const toDo = new Set(lines.filter((line) => line.status === 'pending').map((line) => line.service_id));
  return {
    id, customer_name, customer_phone, customer_notes, notes, business_date, visit_status, source, token, arrived_at, version,
    // Only while the client is theirs to serve.
    client_alert: lines.length ? client_alert : null,
    last_formula: lines.length && last_formula ? withoutClient(last_formula) : null,
    patch_warnings: patch_warnings.filter((warning) => toDo.has(warning.service_id)),
    starts_at: start,
    ends_at: end,
    local_start: lines.find((line) => line.starts_at === start)?.local_start ?? visit.local_start,
    duration_minutes: Math.round((Date.parse(end) - Date.parse(start)) / 60_000),
    lines,
  };
}

export function customerFor(userId: string, customer: any): any {
  if (!customer || seesAll(userId)) return customer ?? null;
  const { id, name, phone, notes } = customer;
  return { id, name, phone, notes };
}

/** Payment references and notes are for whoever takes the money. */
export function billFor(userId: string, bill: any): any {
  if (!bill || seesAll(userId)) return bill;
  const { payment_details: _details, ...rest } = bill;
  return rest;
}
