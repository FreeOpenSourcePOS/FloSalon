/**
 * Erasing a client on request (docs/design/repeat-visits.md 1.5). The card stays, so that links hold; what
 * says who they were is emptied. Bill amounts, refund documents and the activity log are never changed.
 */
import type { EraseClientAnswer } from '../../shared/client-types';
import { getDatabase, now, withTxn } from '../db';
import { audit } from './audit';
import { hasPermission } from './authorization';
import { liveClient, refuse } from './client-health';
import { adjustPoints, pointsWallet } from './loyalty';
import { isHeld } from './prepaid';
import { storeContext } from './store-context';
import { object } from './visit-draft';
import { fail } from './visit-errors';

const ERASED_NAME = 'Erased client';

/** Their bookings, and those made without a card under their phone. Binds @client and @phone. */
const THEIRS = '(a.customer_id = @client OR (a.customer_id IS NULL AND a.customer_phone = @phone))';

function refuseIfOpen(who: { client: string; phone: string | null }): void {
  const db = getDatabase();
  const unpaid = db.prepare(`SELECT 1 FROM orders o WHERE o.status != 'cancelled'
    AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.order_id = o.id AND b.payment_status = 'paid')
    AND (o.customer_id = @client OR EXISTS (SELECT 1 FROM order_items i JOIN appointment_services l ON l.order_item_id = i.id
      JOIN appointments a ON a.id = l.appointment_id WHERE i.order_id = o.id AND i.status != 'cancelled' AND ${THEIRS}))`).get(who);
  if (unpaid) refuse('unpaid_ticket', 'This client has a ticket that is not paid. Take the payment or cancel it first.');
  const coming = db.prepare(`SELECT 1 FROM appointments a WHERE ${THEIRS} AND (a.status = 'in_service'
    OR (a.status IN ('booked', 'confirmed', 'arrived') AND a.business_date >= @today))`).get({ ...who, today: storeContext().today });
  if (coming) refuse('coming_appointment', 'This client has an appointment still to come. Cancel it first.');
}

/** Closes what is left of what they hold without money back, and answers its value. */
function cancelBalances(customerId: string, userId: string, asked: boolean): number {
  const db = getDatabase();
  // Someone it is shared with may have it on their ticket.
  const held = db.prepare("SELECT id FROM prepaid WHERE customer_id = ? AND status = 'active'").all(customerId) as { id: string }[];
  if (held.some((row) => isHeld(row.id))) refuse('unpaid_ticket', 'What this client holds is on a ticket that is not paid. Take the payment or cancel it first.');
  const left = db.prepare(`SELECT e.prepaid_id, e.group_index, SUM(e.sessions) AS sessions, SUM(e.amount) AS amount, SUM(e.base) AS base
    FROM prepaid_entries e JOIN prepaid p ON p.id = e.prepaid_id WHERE p.customer_id = ? AND p.status = 'active'
    GROUP BY e.prepaid_id, e.group_index HAVING SUM(e.sessions) > 0 OR SUM(e.amount) > 0.0005`)
    .all(customerId) as { prepaid_id: string; group_index: number | null; sessions: number; amount: number; base: number }[];
  if (!left.length) return 0;
  if (!asked) refuse('has_balance', 'This client still has something paid in advance. Refund it, or cancel what is left.');
  if (!hasPermission(userId, 'prepaid.cancel')) fail('Only an owner can cancel what is left', 403);
  const write = db.prepare(`INSERT INTO prepaid_entries
      (prepaid_id, group_index, sessions, amount, base, reason, business_date, at, created_by)
    VALUES (?, ?, ?, ?, ?, 'cancel', ?, ?, ?)`);
  const close = db.prepare("UPDATE prepaid SET status = 'cancelled', version = version + 1, updated_at = ? WHERE id = ?");
  const { today } = storeContext();
  for (const row of left) write.run(row.prepaid_id, row.group_index, -row.sessions, -row.amount, -row.base, today, now(), userId);
  for (const id of new Set(left.map((row) => row.prepaid_id))) close.run(now(), id);
  return Math.round(left.reduce((sum, row) => sum + row.amount, 0) * 1000) / 1000;
}

/** Waitlist entries and the record of messages, also those of bookings made without a card under their phone. */
function removeWaitingAndMessages(who: { client: string; phone: string | null }): void {
  const db = getDatabase();
  db.prepare(`DELETE FROM client_messages WHERE customer_id = @client
    OR appointment_id IN (SELECT a.id FROM appointments a WHERE ${THEIRS})`).run(who);
  // Takes the messages of the entries with it.
  db.prepare('DELETE FROM waitlist WHERE customer_id = @client OR (customer_id IS NULL AND customer_phone = @phone)').run(who);
}

/** Empties names, phone and notes in the bookings, their history and the tickets. */
function emptyBookings(who: { client: string; phone: string | null }): void {
  const db = getDatabase();
  const visits = new Set((db.prepare(`SELECT a.id FROM appointments a WHERE ${THEIRS}`).all(who) as { id: string }[]).map((row) => row.id));
  const events = db.prepare(`SELECT id, appointment_id, reason, data FROM visit_events
    WHERE appointment_id IN (SELECT value FROM json_each(@visits))
      OR json_extract(data, '$.before.customer_id') = @client OR json_extract(data, '$.after.customer_id') = @client`)
    .all({ visits: JSON.stringify([...visits]), client: who.client }) as
    { id: string; appointment_id: string; reason: string | null; data: string | null }[];
  const save = db.prepare('UPDATE visit_events SET data = ?, reason = ? WHERE id = ?');
  const products: number[] = [];
  for (const event of events) {
    const data = JSON.parse(event.data || '{}');
    const own = visits.has(event.appointment_id);
    for (const side of [data.before, data.after]) {
      // A booking that was another client's before keeps their side of the history.
      if (side && (side.customer_id === who.client || (own && !side.customer_id))) {
        Object.assign(side, { customer_name: ERASED_NAME, customer_phone: null, notes: null });
      }
    }
    // A note typed with a change of status may say anything; the fixed reasons are single words.
    const typed = own && !!event.reason && !/^[a-z_]+$/.test(event.reason);
    if (own && data.note) data.note = null;
    if (own && Array.isArray(data.items)) products.push(...data.items);
    save.run(JSON.stringify(data), typed ? null : event.reason, event.id);
  }

  db.prepare(`UPDATE order_items SET special_instructions = NULL WHERE id IN (
      SELECT l.order_item_id FROM appointment_services l WHERE l.appointment_id IN (SELECT value FROM json_each(@visits))
      UNION SELECT value FROM json_each(@products)
      UNION SELECT i.id FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.customer_id = @client
        AND NOT EXISTS (SELECT 1 FROM appointment_services l WHERE l.order_item_id = i.id
          AND l.appointment_id NOT IN (SELECT value FROM json_each(@visits))))`)
    .run({ visits: JSON.stringify([...visits]), products: JSON.stringify(products), client: who.client });
  db.prepare('UPDATE orders SET special_instructions = NULL WHERE customer_id = ?').run(who.client);
  db.prepare(`UPDATE appointments AS a SET customer_name = @name, customer_phone = NULL, notes = NULL, version = version + 1,
    updated_at = @at WHERE ${THEIRS}`).run({ ...who, name: ERASED_NAME, at: now() });
}

export function eraseClient(customerId: string, input: unknown, userId: string): EraseClientAnswer {
  const asked = object(input).cancel_balances === true;
  withTxn(() => {
    const db = getDatabase();
    const client = liveClient(customerId);
    const who = { client: customerId, phone: client.phone || null };
    refuseIfOpen(who);
    const cancelled = cancelBalances(customerId, userId, asked);

    // The ledger keeps its sum; one change of points is a million at most.
    for (let points = pointsWallet(customerId).balance; points; points = pointsWallet(customerId).balance) {
      adjustPoints(customerId, userId, { points: -Math.max(-1_000_000, Math.min(1_000_000, points)), reason: ERASED_NAME });
    }
    db.prepare('UPDATE loyalty_ledger SET description = NULL WHERE customer_id = ?').run(customerId);
    removeWaitingAndMessages(who);
    emptyBookings(who);
    for (const table of ['client_health', 'patch_tests', 'colour_formulas', 'prepaid_people']) {
      db.prepare(`DELETE FROM ${table} WHERE customer_id = ?`).run(customerId);
    }
    db.prepare('UPDATE prepaid_entries SET note = NULL WHERE prepaid_id IN (SELECT id FROM prepaid WHERE customer_id = ?)').run(customerId);
    db.prepare('UPDATE prepaid SET receiver_name = NULL WHERE customer_id = ?').run(customerId);

    // A paid tax invoice names its client.
    const invoiced = !!client.gstin && !!db.prepare("SELECT 1 FROM bills WHERE customer_id = ? AND payment_status = 'paid'").get(customerId);
    db.prepare(`UPDATE customers SET name = CASE WHEN @invoiced THEN name ELSE @name END,
        gstin = CASE WHEN @invoiced THEN gstin END, customer_state_code = CASE WHEN @invoiced THEN customer_state_code END,
        phone = NULL, country_code = NULL, email = NULL, address = NULL, notes = NULL, preferred_stylist_id = NULL,
        is_active = 0, erased_at = @at, updated_at = @at WHERE id = @client`)
      .run({ client: customerId, invoiced: invoiced ? 1 : 0, name: ERASED_NAME, at: now() });
    audit({ userId, action: 'client.erased', entity: 'customer', entityId: customerId, amount: cancelled || null });
  });
  return { message: 'Customer erased' };
}
