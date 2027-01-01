/**
 * Keeps visits and tickets in step (docs/design/scheduler.md 4.1). Every change to one that touches the
 * other is made here or through here, and every function expects to run inside the caller's transaction.
 */
import { randomUUID } from 'node:crypto';
import { getDatabase, getSettingValue, now } from '../db';
import { normalizeOptionalPhone } from '../lib/phone';
import { insertOrderItems, markItem, recalculateOrder } from './order-totals';
import { cancelTicket, createOrder, hasPayments, isPaid } from './orders';
import { dataAround, dateOf } from './visit-draft';
import { fail } from './visit-errors';
import { addEvent, snapshot } from './visit-events';
import { clientEnd, termsFor, type StoredLine } from './visit-plan';
import { readLines, readRow, ticketsOf, type VisitRow } from './visit-read';

const MAX_MINUTES = 1440;
const SCHEDULE_FIELDS = ['staff_id', 'resource_id', 'starts_at', 'duration', 'processing', 'finishing', 'cleanup'] as const;
const GONE = "('cancelled', 'no_show')";

export const linesOf = (visitId: string): StoredLine[] => readLines([visitId]).get(visitId)!;

/** The visits that share a ticket with this one, itself included. */
export function sharedWith(row: VisitRow): string[] {
  if (!row.group_id || !row.one_ticket) return [row.id];
  return (getDatabase().prepare(`SELECT id FROM appointments WHERE group_id = ? AND (id = ? OR status NOT IN ${GONE})
    ORDER BY created_at, rowid`).all(row.group_id, row.id) as { id: string }[]).map((visit) => visit.id);
}

export const allTickets = (visitIds: string[]): number[] =>
  [...new Set([...ticketsOf(visitIds).values()].flat())].sort((a, b) => a - b);

/** The newest ticket that still takes new work. */
export function openTicket(visitIds: string[]): number | undefined {
  const open = getDatabase().prepare("SELECT 1 FROM orders WHERE id = ? AND status NOT IN ('completed', 'cancelled')");
  return allTickets(visitIds).reverse().find((id) => open.get(id) && !isPaid(id));
}

export const orderOfItem = (itemId: number | null): number | undefined => (itemId === null ? undefined
  : (getDatabase().prepare('SELECT order_id FROM order_items WHERE id = ?').get(itemId) as { order_id: number } | undefined)?.order_id);

const hasItems = (orderId: number): boolean =>
  !!getDatabase().prepare("SELECT 1 FROM order_items WHERE order_id = ? AND status != 'cancelled'").get(orderId);

/** The status that the lines of a visit add up to. */
function settle(visitId: string): void {
  const row = readRow(visitId);
  if (row.status === 'cancelled' || row.status === 'no_show') return;
  const states = linesOf(visitId).map((line) => line.status);
  let status = row.status;
  if (states.includes('in_progress')) status = 'in_service';
  else if (states.length && states.every((state) => state === 'done')) status = 'done';
  else if (states.includes('done')) status = 'in_service';
  else if (status === 'in_service' || status === 'done') {
    // With no service left, products may still have to be paid for.
    status = !states.length && allTickets([visitId]).some(hasItems) ? 'done' : 'arrived';
  }
  if (status === row.status) return;
  getDatabase().prepare(`UPDATE appointments SET status = @status,
    arrived_at = CASE WHEN @status = 'done' THEN arrived_at ELSE COALESCE(arrived_at, @at) END WHERE id = @id`)
    .run({ id: visitId, status, at: new Date().toISOString() });
}

/** `starts_at` and the length of a visit follow its timed lines; it stays on its business day. */
function sumUp(visitId: string): void {
  const timed = linesOf(visitId).filter((line) => line.starts_at);
  if (!timed.length) return;
  const start = Math.min(...timed.map((line) => Date.parse(line.starts_at!)));
  const minutes = Math.round((Math.max(...timed.map(clientEnd)) - start) / 60_000);
  const startsAt = new Date(start).toISOString();
  if (dateOf(startsAt, dataAround([])) !== readRow(visitId).business_date) return;
  getDatabase().prepare('UPDATE appointments SET starts_at = ?, duration_minutes = ? WHERE id = ?')
    .run(startsAt, Math.min(MAX_MINUTES, Math.max(1, minutes)), visitId);
}

const bump = (visitId: string) =>
  getDatabase().prepare('UPDATE appointments SET version = version + 1, updated_at = ? WHERE id = ?').run(now(), visitId);

/**
 * One change to a visit after it was booked: `work` writes it, then the status and times follow the lines,
 * the version goes up and the history gets the visit before and after.
 */
export function changeVisit(
  visitId: string, userId: string | null, type: string,
  work: () => Record<string, unknown> | void, reason?: string,
): void {
  const before = snapshot(visitId);
  const detail = work() ?? {};
  settle(visitId);
  sumUp(visitId);
  bump(visitId);
  addEvent(visitId, userId, type, { reason, data: { ...detail, before, after: snapshot(visitId) } });
}

/** As on the POS, a phone number brings its customer or makes a new one; without a number there is none. */
function customerForTicket(row: VisitRow): string | null {
  const db = getDatabase();
  if (row.customer_id) return row.customer_id;
  const phone = normalizeOptionalPhone(row.customer_phone, getSettingValue('country') || '');
  if (!phone.e164) return null;
  const known = db.prepare('SELECT id FROM customers WHERE phone = ?').get(phone.e164) as { id: string } | undefined;
  const id = known?.id ?? `cust-${randomUUID()}`;
  if (!known) {
    db.prepare('INSERT INTO customers (id, name, phone, country_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, row.customer_name, phone.e164, phone.countryCode, now(), now());
  }
  db.prepare('UPDATE appointments SET customer_id = ? WHERE id = ?').run(id, row.id);
  return id;
}

/** A group's ticket is in the payer's name. */
function ticketCustomer(row: VisitRow, shared: string[]): string | null {
  if (shared.length === 1) return customerForTicket(row);
  return row.payer_customer_id ?? customerForTicket(readRow(shared[0]));
}

/** The ticket is in the name of whoever does its first service. */
const nameTicket = (orderId: number) => getDatabase().prepare(`UPDATE orders SET stylist_id = (SELECT performed_by_user_id
  FROM order_items WHERE order_id = orders.id AND status != 'cancelled' AND performed_by_user_id IS NOT NULL ORDER BY id LIMIT 1)
  WHERE id = ?`).run(orderId);

/** A ticket is in service once a line on it has begun. */
export function setInService(orderId: number | undefined): void {
  if (orderId === undefined) return;
  getDatabase().prepare(`UPDATE orders SET status = 'in-service', in_service_at = COALESCE(in_service_at, @at), updated_at = @at
    WHERE id = @id AND status = 'pending' AND EXISTS (SELECT 1 FROM appointment_services l
      JOIN order_items i ON i.id = l.order_item_id WHERE i.order_id = @id AND l.started_at IS NOT NULL)`)
    .run({ id: orderId, at: now() });
}

export interface ProductItem {
  product_id: string;
  quantity: unknown;
  performed_by_user_id: string | null;
}

/**
 * Puts every line not yet on a ticket, and `products`, on the open ticket of the visit (or of its group),
 * making one when there is none. Lines keep their agreed price. Returns the ticket and the product items.
 */
export function putOnTicket(visitId: string, userId: string, products: ProductItem[] = []): { orderId?: number; productItems: number[] } {
  const db = getDatabase();
  const row = readRow(visitId);
  const shared = sharedWith(row);
  const open = openTicket(shared);
  const waiting = shared.flatMap((id) => {
    const name = readRow(id).customer_name;
    return linesOf(id).filter((line) => line.order_item_id === null).map((line) => ({ visit: id, name, line }));
  });
  if (!waiting.length && !products.length) return { orderId: open, productItems: [] };

  // On a group ticket each item says whose it is.
  const forWhom = (name: string) => (shared.length > 1 ? name : undefined);
  const items = [
    ...waiting.map(({ name, line }) => ({
      product_id: line.service_id, quantity: 1, performed_by_user_id: line.staff_id, special_instructions: forWhom(name),
    })),
    ...products.map((product) => ({ ...product, special_instructions: forWhom(row.customer_name) })),
  ];
  const agreedPrices = waiting.map(({ line }) => line.price);
  const { last } = db.prepare('SELECT COALESCE(MAX(id), 0) AS last FROM order_items').get() as { last: number };
  let orderId = open;
  if (orderId === undefined) {
    orderId = createOrder({ userId, customerId: ticketCustomer(row, shared), items, agreedPrices }).id as number;
  } else {
    const { customer_id } = db.prepare('SELECT customer_id FROM orders WHERE id = ?').get(orderId) as { customer_id: string | null };
    insertOrderItems(orderId, items, { customerId: customer_id, stylistId: null, isNewOrder: false, agreedPrices, userId });
    recalculateOrder(orderId);
  }
  nameTicket(orderId);

  const added = (db.prepare('SELECT id FROM order_items WHERE order_id = ? AND id > ? ORDER BY id').all(orderId, last) as { id: number }[])
    .map((item) => item.id);
  const link = db.prepare('UPDATE appointment_services SET order_item_id = ? WHERE id = ?');
  waiting.forEach(({ line }, index) => link.run(added[index], line.id));
  setInService(orderId);
  const first = db.prepare('UPDATE appointments SET order_id = COALESCE(order_id, ?) WHERE id = ?');
  for (const id of new Set([...waiting.map((entry) => entry.visit), ...(products.length ? [visitId] : [])])) {
    first.run(orderId, id);
    // The caller records the change to its own visit.
    if (id !== visitId) {
      bump(id);
      addEvent(id, userId, 'changed', { data: { order_id: orderId } });
    }
  }
  return { orderId, productItems: added.slice(waiting.length) };
}

/** Who does a line, on its ticket too. A paid ticket stays as it was. */
export function setPerson(itemId: number, staffId: string | null): void {
  const orderId = orderOfItem(itemId);
  if (orderId === undefined || isPaid(orderId)) return;
  getDatabase().prepare('UPDATE order_items SET performed_by_user_id = ?, updated_at = ? WHERE id = ?').run(staffId, now(), itemId);
  nameTicket(orderId);
}

export function setItemStatus(itemId: number | null, status: 'pending' | 'in-service' | 'served'): void {
  const orderId = orderOfItem(itemId);
  if (orderId === undefined || isPaid(orderId)) return;
  getDatabase().prepare(`UPDATE order_items SET status = ?, updated_at = ? WHERE id = ? AND status != 'cancelled'
    AND order_id IN (SELECT id FROM orders WHERE status NOT IN ('completed', 'cancelled'))`).run(status, now(), itemId);
}

/** The visits with work or products on a ticket, the payer's first. */
function visitsOn(orderId: number): string[] {
  return (getDatabase().prepare(`
    SELECT a.id FROM appointments a
    LEFT JOIN appointment_groups g ON g.id = a.group_id
    WHERE a.status NOT IN ${GONE} AND (a.order_id = @orderId
      OR a.id IN (SELECT l.appointment_id FROM appointment_services l JOIN order_items i ON i.id = l.order_item_id
        WHERE i.order_id = @orderId AND l.status != 'removed')
      OR a.id IN (SELECT e.appointment_id FROM visit_events e JOIN json_each(e.data, '$.items') added
        JOIN order_items i ON i.id = added.value WHERE e.type = 'changed' AND i.order_id = @orderId))
    ORDER BY a.customer_id IS g.payer_customer_id DESC, a.created_at, a.rowid`).all({ orderId }) as { id: string }[])
    .map((visit) => visit.id);
}

/** A cancelled ticket frees its visits: each goes back to what its lines say and can get a new ticket. */
export function releaseTicket(orderId: number): void {
  const db = getDatabase();
  for (const id of visitsOn(orderId)) {
    changeVisit(id, null, 'status', () => {
      db.prepare(`UPDATE appointment_services SET order_item_id = NULL WHERE appointment_id = ? AND status != 'removed'
        AND order_item_id IN (SELECT id FROM order_items WHERE order_id = ?)`).run(id, orderId);
      db.prepare('UPDATE appointments SET order_id = NULL WHERE id = ? AND order_id = ?').run(id, orderId);
    }, 'ticket_cancelled');
  }
}

/** Takes a visit that is being cancelled off its tickets. Call before its status changes. */
export function dropFromTicket(visitId: string, userId: string): void {
  const db = getDatabase();
  for (const orderId of allTickets([visitId])) {
    if (hasPayments(orderId)) fail('This appointment has payments and cannot be cancelled', 409);
    if (visitsOn(orderId).every((id) => id === visitId)) {
      cancelTicket(orderId, userId, null, now());
      continue;
    }
    // Others share the ticket: only this person's items leave it.
    const mine = db.prepare(`SELECT id FROM order_items WHERE order_id = @orderId AND status != 'cancelled' AND id IN (
      SELECT order_item_id FROM appointment_services WHERE appointment_id = @visitId AND status != 'removed'
      UNION SELECT added.value FROM visit_events e JOIN json_each(e.data, '$.items') added
        WHERE e.type = 'changed' AND e.appointment_id = @visitId)`).all({ orderId, visitId }) as { id: number }[];
    for (const item of mine) markItem(orderId, item.id, true, userId);
    if (!hasItems(orderId)) cancelTicket(orderId, userId, null, now());
  }
  db.prepare("UPDATE appointment_services SET order_item_id = NULL WHERE appointment_id = ? AND status != 'removed'").run(visitId);
  db.prepare('UPDATE appointments SET order_id = NULL WHERE id = ?').run(visitId);
}

/** An item cancelled or restored in the Tickets screen: its line follows. */
export function followItem(itemId: number, cancelled: boolean, userId: string): void {
  const db = getDatabase();
  const line = db.prepare(`SELECT l.id, l.appointment_id, l.started_at, l.done_at, l.status, a.status AS visit_status
    FROM appointment_services l JOIN appointments a ON a.id = l.appointment_id WHERE l.order_item_id = ?`).get(itemId) as {
    id: string; appointment_id: string; started_at: string | null; done_at: string | null; status: string; visit_status: string;
  } | undefined;
  if (!line || (line.status === 'removed') === cancelled) return;
  const back = line.done_at ? 'done' : line.started_at ? 'in_progress' : line.visit_status === 'done' ? 'done' : 'pending';
  changeVisit(line.appointment_id, userId, 'changed', () => {
    db.prepare('UPDATE appointment_services SET status = ? WHERE id = ?').run(cancelled ? 'removed' : back, line.id);
  });
}

/** Services added to a visit's ticket in the Tickets screen get a line. `last` is the item id before them. */
export function followAdded(orderId: number, last: number, userId: string): void {
  const db = getDatabase();
  const [visitId] = visitsOn(orderId);
  if (!visitId) return;
  const items = db.prepare(`SELECT p.*, i.id AS item_id, i.unit_price, i.performed_by_user_id
    FROM order_items i JOIN products p ON p.id = i.product_id
    WHERE i.order_id = ? AND i.id > ? AND p.kind = 'service' ORDER BY i.id`).all(orderId, last) as any[];
  if (!items.length) return;
  const row = readRow(visitId);
  const done = row.status === 'done';
  changeVisit(visitId, userId, 'changed', () => {
    const insert = db.prepare(`INSERT INTO appointment_services (id, appointment_id, sort_order, product_id, name, price, service_minutes,
        staff_id, starts_at, duration, processing, finishing, cleanup, status, done_at, order_item_id)
      VALUES (@id, @visitId, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM appointment_services WHERE appointment_id = @visitId),
        @product, @name, @price, @minutes, (SELECT id FROM staff WHERE id = @staff), @startsAt, @minutes, @processing, @finishing,
        @cleanup, @status, @doneAt, @item)`);
    for (const item of items) {
      const ends = linesOf(visitId).flatMap((line) => (line.starts_at ? [clientEnd(line)] : []));
      const { minutes } = termsFor(item.performed_by_user_id, item);
      insert.run({
        id: randomUUID(), visitId, product: item.id, name: item.name, price: item.unit_price, minutes,
        staff: item.performed_by_user_id,
        // A walk-in's waiting services have no time until they begin.
        startsAt: row.source === 'walk_in' || !ends.length ? null : new Date(Math.max(...ends)).toISOString(),
        processing: item.processing_minutes || 0, finishing: item.finishing_minutes || 0, cleanup: item.cleanup_minutes || 0,
        status: done ? 'done' : 'pending', doneAt: done ? new Date().toISOString() : null, item: item.item_id,
      });
    }
  });
}

/** After a booked visit was changed: its ticket follows. A paid service does not change. */
export function followSaved(visitId: string, before: VisitRow, saved: StoredLine[], lines: StoredLine[], userId: string): void {
  for (const old of saved) {
    const line = lines.find((other) => other.id === old.id);
    if (!line || old.order_item_id === null) continue;
    if (isPaid(orderOfItem(old.order_item_id)) && SCHEDULE_FIELDS.some((field) => old[field] !== line[field])) {
      fail('A paid service cannot be changed', 409);
    }
    if (old.staff_id !== line.staff_id) setPerson(old.order_item_id, line.staff_id);
  }
  const row = readRow(visitId);
  const shared = sharedWith(row);
  if (!allTickets(shared).length) return;
  const open = openTicket(shared);
  if (open !== undefined && row.customer_id !== before.customer_id) {
    // A group's ticket stays in the payer's name, but what the former client's package covers comes off it.
    if (shared.length === 1) getDatabase().prepare('UPDATE orders SET customer_id = ? WHERE id = ?').run(row.customer_id, open);
    recalculateOrder(open);
  }
  putOnTicket(visitId, userId);
  settle(visitId);
}
