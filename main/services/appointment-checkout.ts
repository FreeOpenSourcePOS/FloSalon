/** From appointment to ticket, and back when the ticket is cancelled. */
import { randomUUID } from 'node:crypto';
import { getDatabase, getSettingValue, now, withTxn } from '../db';
import { normalizeOptionalPhone } from '../lib/phone';
import { createOrder } from './orders';
import { fail } from './visit-errors';
import { addEvent, snapshot } from './visit-events';
import { getVisit, readLines, readRow, type VisitRow } from './visit-read';

/** As on the POS, a phone number brings its customer or makes a new one; without a number there is none. */
function customerForTicket(row: VisitRow): string | null {
  const db = getDatabase();
  if (row.customer_id) return row.customer_id;
  const phone = normalizeOptionalPhone(row.customer_phone, getSettingValue('country') || '');
  if (!phone.e164) return null;
  const known = db.prepare('SELECT id FROM customers WHERE phone = ?').get(phone.e164) as { id: string } | undefined;
  if (known) return known.id;
  const id = `cust-${randomUUID()}`;
  db.prepare('INSERT INTO customers (id, name, phone, country_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, row.customer_name, phone.e164, phone.countryCode, now(), now());
  return id;
}

/** A cancelled ticket frees its appointments: they can be changed or checked out again. */
export function releaseTicket(orderId: unknown, at: string): void {
  const db = getDatabase();
  const visits = db.prepare('SELECT id FROM appointments WHERE order_id = ?').all(orderId) as { id: string }[];
  for (const { id } of visits) {
    const before = snapshot(id);
    db.prepare(`UPDATE appointment_services SET status = 'pending', done_at = NULL, order_item_id = NULL
      WHERE status != 'removed' AND appointment_id = ?`).run(id);
    db.prepare(`UPDATE appointments SET order_id = NULL, status = 'arrived', arrived_at = COALESCE(arrived_at, @at),
      version = version + 1, updated_at = @at WHERE id = @id`).run({ id, at });
    addEvent(id, null, 'status', { reason: 'ticket_cancelled', data: { before, after: snapshot(id) } });
  }
}

/** Turns the appointment into a ticket at the booked prices, once. */
export function checkOutAppointment(id: string, userId: string) {
  const order = withTxn(() => {
    const row = readRow(id);
    if (row.order_id) fail('This appointment is already checked out', 409);
    if (row.status === 'cancelled' || row.status === 'no_show') fail('Book this appointment again before checking it out', 409);
    const db = getDatabase();
    const before = snapshot(id);
    const lines = readLines([id]).get(id)!;
    for (const line of lines) {
      if (!db.prepare("SELECT id FROM products WHERE id = ? AND kind = 'service' AND deleted_at IS NULL").get(line.service_id)) {
        fail(`${line.name} is no longer a service. Choose another one first.`, 409);
      }
    }
    const customerId = customerForTicket(row);
    const created = createOrder({
      userId,
      customerId,
      stylistId: lines.find((line) => line.staff_id)?.staff_id ?? null,
      items: lines.map((line) => ({ product_id: line.service_id, quantity: 1, performed_by_user_id: line.staff_id })),
      agreedPrices: lines.map((line) => line.price),
    });
    const items = db.prepare('SELECT id FROM order_items WHERE order_id = ? ORDER BY id').all(created.id) as { id: number }[];
    const link = db.prepare("UPDATE appointment_services SET status = 'done', done_at = COALESCE(done_at, ?), order_item_id = ? WHERE id = ?");
    lines.forEach((line, index) => link.run(now(), items[index].id, line.id));
    db.prepare("UPDATE appointments SET order_id = ?, customer_id = ?, status = 'done', version = version + 1, updated_at = ? WHERE id = ?")
      .run(created.id, customerId ?? (before as any).customer_id, now(), id);
    addEvent(id, userId, 'status', { data: { before, after: snapshot(id) } });
    return created;
  });
  return { order, appointment: getVisit(id) };
}
