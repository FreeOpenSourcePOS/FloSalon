/**
 * The lines of a visit (`appointment_services`): how the one-person, one-after-another appointments of the
 * old appointment screen are laid out in them. Takes the database as an argument, because migrations use it.
 */
import type Database from 'better-sqlite3';
import { businessDateForInstant } from '../../shared/business-date';

export interface OldService {
  product_id: string;
  name: string;
  /** The length the service was booked with. The calendar time (`duration`) can differ from it. */
  duration_minutes: number;
  price: number;
}

export interface VisitForLines {
  id: string;
  staff_id: string | null;
  starts_at: string;
  duration_minutes: number;
  status: string;
  done_at?: string | null;
}

export function businessDateOf(startsAt: string, timezone: string, businessDayStart: string): string {
  return businessDateForInstant({ instant: new Date(startsAt), timezone, startTime: businessDayStart });
}

/**
 * Replaces the lines of a visit with one line per service, starting one after another. Together they fill
 * exactly the visit's time: the last line takes any extra minutes, and a shorter visit cuts from the end.
 */
export function writeLines(db: Database.Database, visit: VisitForLines, services: OldService[], orderItemIds: (number | null)[] = []): void {
  db.prepare('DELETE FROM appointment_services WHERE appointment_id = ?').run(visit.id);
  const insert = db.prepare(`INSERT INTO appointment_services
    (id, appointment_id, sort_order, product_id, name, price, staff_id, starts_at, duration, service_minutes, status, done_at, order_item_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const start = Date.parse(visit.starts_at);
  const total = visit.duration_minutes;
  let used = 0;
  services.forEach((service, index) => {
    const left = Math.max(0, total - used);
    const duration = index === services.length - 1 ? left : Math.min(service.duration_minutes, left);
    insert.run(
      `${visit.id}-${index}`, visit.id, index, service.product_id, service.name, service.price, visit.staff_id,
      new Date(start + Math.min(used, total) * 60_000).toISOString(), duration, service.duration_minutes,
      visit.status === 'done' ? 'done' : 'pending', visit.done_at ?? null, orderItemIds[index] ?? null,
    );
    used += duration;
  });
}

/** Writes appointments of schema 3 to 7 (from the old tables, or an old export) into the visit tables. */
export function insertOldAppointments(
  db: Database.Database, appointments: any[], services: any[], timezone: string, businessDayStart: string,
): void {
  const insert = db.prepare(`INSERT INTO appointments
    (id, customer_id, customer_name, customer_phone, staff_id, starts_at, duration_minutes, status, notes, order_id,
      created_by, created_at, updated_at, business_date, arrived_at)
    VALUES (@id, @customer_id, @customer_name, @customer_phone, @staff_id, @starts_at, @duration_minutes, @status, @notes, @order_id,
      @created_by, @created_at, @updated_at, @business_date, @arrived_at)`);
  const items = db.prepare('SELECT id, product_id FROM order_items WHERE order_id = ? ORDER BY id');
  const byVisit = new Map<string, any[]>();
  for (const service of [...services].sort((a, b) => a.sort_order - b.sort_order)) {
    byVisit.set(service.appointment_id, [...(byVisit.get(service.appointment_id) ?? []), service]);
  }
  for (const old of appointments) {
    const visit = {
      customer_id: null, customer_phone: null, notes: null, order_id: null, created_by: null, ...old,
      status: old.status === 'completed' ? 'done' : old.status,
    };
    insert.run({
      ...visit,
      business_date: businessDateOf(visit.starts_at, timezone, businessDayStart),
      arrived_at: visit.status === 'arrived' ? visit.updated_at : null,
    });
    const lines = byVisit.get(visit.id) ?? [];
    // Each service takes the first line of the ticket still free for its product.
    const free = visit.order_id ? items.all(visit.order_id) as { id: number; product_id: string }[] : [];
    const links = lines.map((service) => {
      const found = free.findIndex((item) => item.product_id === service.product_id);
      return found < 0 ? null : free.splice(found, 1)[0].id;
    });
    writeLines(db, visit, lines, links);
  }
}
