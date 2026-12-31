/** Groups and families (docs/design/scheduler.md 4.1): visits booked together, with one ticket or separate ones. */
import { randomUUID } from 'node:crypto';
import { getDatabase, now } from '../db';
import { fail } from './visit-errors';
import { addEvent } from './visit-events';
import { findRow, type VisitRow } from './visit-read';

/**
 * `group_with` joins the group of another visit, starting one if it has none. `one_ticket` is the group's
 * choice, which locks with its first ticket. Call `save` inside the booking transaction.
 */
export function readGroup(body: any, row: VisitRow | undefined, userId: string): { group_id: string | null; save: () => void } {
  let groupId = row?.group_id ?? null;
  let other: VisitRow | undefined;
  if (!row && body.group_with !== undefined && body.group_with !== null) {
    other = typeof body.group_with === 'string' ? findRow(body.group_with) : undefined;
    if (!other) fail('Appointment not found', 404);
    groupId = other!.group_id ?? randomUUID();
  }
  const choice = body.one_ticket === undefined ? undefined : body.one_ticket === true ? 1 : 0;
  if (choice !== undefined && !groupId) fail('Only a group can share a ticket');

  const save = () => {
    if (!groupId) return;
    const db = getDatabase();
    const current = db.prepare('SELECT one_ticket FROM appointment_groups WHERE id = ?').get(groupId) as { one_ticket: number } | undefined;
    if (current && choice !== undefined && choice !== current.one_ticket
      && db.prepare('SELECT 1 FROM appointments WHERE group_id = ? AND order_id IS NOT NULL').get(groupId)) {
      fail('The tickets of this group are already made', 409);
    }
    if (!current) {
      db.prepare('INSERT INTO appointment_groups (id, payer_customer_id, one_ticket) VALUES (?, ?, ?)')
        .run(groupId, other!.customer_id, choice ?? 0);
    } else if (choice !== undefined) {
      db.prepare('UPDATE appointment_groups SET one_ticket = ? WHERE id = ?').run(choice, groupId);
    }
    if (other && !other.group_id) {
      db.prepare('UPDATE appointments SET group_id = ?, version = version + 1, updated_at = ? WHERE id = ?').run(groupId, now(), other.id);
      addEvent(other.id, userId, 'changed', { data: { group_id: groupId } });
    }
  };
  return { group_id: groupId, save };
}
