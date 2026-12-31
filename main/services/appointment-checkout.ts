/** From visit to ticket at the desk: "Check out" (docs/design/scheduler.md 4.1). */
import { getDatabase, withTxn } from '../db';
import { fail } from './visit-errors';
import { getVisit, readRow } from './visit-read';
import { allTickets, changeVisit, linesOf, openTicket, putOnTicket, sharedWith } from './visit-ticket';

/**
 * Makes or completes the ticket at the booked prices; a group with one ticket gets everyone's services on it.
 * Unless this visit is in service, its services count as done (quick desk use). Others keep their status.
 */
export function checkOutAppointment(id: string, userId: string) {
  const order = withTxn(() => {
    const db = getDatabase();
    const row = readRow(id);
    if (row.status === 'cancelled' || row.status === 'no_show') fail('Book this appointment again before checking it out', 409);
    const shared = sharedWith(row);
    const lines = shared.flatMap(linesOf);
    const waiting = lines.filter((line) => line.order_item_id === null);
    const tickets = allTickets(shared);
    if (tickets.length && row.status === 'done' && (shared.length === 1 || !waiting.length)) {
      fail('This appointment is already checked out', 409);
    }
    if (!tickets.length && !lines.length) fail('Add a service first', 409);
    for (const line of waiting) {
      if (!db.prepare("SELECT id FROM products WHERE id = ? AND kind = 'service' AND deleted_at IS NULL").get(line.service_id)) {
        fail(`${line.name} is no longer a service. Choose another one first.`, 409);
      }
    }

    let orderId: number | undefined;
    changeVisit(id, userId, 'status', () => {
      if (row.status !== 'in_service') {
        db.prepare("UPDATE appointment_services SET status = 'done', done_at = ? WHERE appointment_id = ? AND status IN ('pending', 'in_progress')")
          .run(new Date().toISOString(), id);
      }
      orderId = putOnTicket(id, userId).orderId;
    });
    // Everything may be paid already, with a service still running.
    return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId ?? openTicket(shared) ?? allTickets(shared).pop());
  });
  return { order: order as any, appointment: getVisit(id) };
}
