/**
 * Merging two cards of one client (docs/design/repeat-visits.md 1.4). Every place that names a client by id is
 * moved here; client-erase.ts empties the same places. There is no undo.
 */
import type { MergeClientsAnswer } from '../../shared/client-types';
import { getDatabase, now, withTxn } from '../db';
import { audit } from './audit';
import { cardClient } from './client-card';
import { liveClient } from './client-health';
import { object } from './visit-draft';
import { fail } from './visit-errors';

/** Columns that only name the client. */
const MOVED: [string, string][] = [
  ['orders', 'customer_id'], ['bills', 'customer_id'], ['appointment_groups', 'payer_customer_id'], ['loyalty_ledger', 'customer_id'],
  ['colour_formulas', 'customer_id'], ['patch_tests', 'customer_id'], ['prepaid', 'customer_id'], ['prepaid', 'buyer_customer_id'],
  ['client_messages', 'customer_id'],
];

/** The kept card's text, then the other's. */
const both = (kept: string | null | undefined, other: string | null | undefined) =>
  [...new Set([kept, other].filter(Boolean))].join('\n') || null;

function mergeHealth(keep: string, gone: string): void {
  const db = getDatabase();
  const read = db.prepare('SELECT * FROM client_health WHERE customer_id = ?');
  const other = read.get(gone) as any;
  if (!other) return;
  const kept = read.get(keep) as any;
  const consent = kept?.consent_at ? kept : other;
  db.prepare('DELETE FROM client_health WHERE customer_id IN (?, ?)').run(keep, gone);
  db.prepare(`INSERT INTO client_health
      (customer_id, allergies, health_notes, guardian_name, consent_at, consent_by, withdrawn_at, updated_at, updated_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    keep, both(kept?.allergies, other.allergies), both(kept?.health_notes, other.health_notes),
    kept?.guardian_name ?? other.guardian_name, consent.consent_at, consent.consent_by,
    consent.consent_at ? null : (kept ?? other).withdrawn_at, now(), (kept ?? other).updated_by,
  );
}

export function mergeClients(input: unknown, userId: string): MergeClientsAnswer {
  const body = object(input);
  const keepId = typeof body.keep_id === 'string' ? body.keep_id : '';
  const goneId = typeof body.merge_id === 'string' ? body.merge_id : '';
  if (!keepId || !goneId || keepId === goneId) fail('Choose two different clients');
  return withTxn(() => {
    const db = getDatabase();
    const kept = liveClient(keepId);
    const gone = liveClient(goneId);
    const pick = (column: string) => kept[column] || gone[column] || null;
    // A tax number and its state belong together.
    const taxed = !kept.gstin && gone.gstin ? gone : kept;

    for (const [table, column] of MOVED) db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`).run(keepId, goneId);
    // Bookings carry a copy of the name and phone; one without a card is theirs by the phone.
    db.prepare(`UPDATE appointments SET customer_id = @keepId, customer_name = @name, customer_phone = @phone
      WHERE customer_id = @goneId OR (customer_id IS NULL AND customer_phone = @gonePhone)`)
      .run({ keepId, goneId, name: kept.name, phone: pick('phone'), gonePhone: gone.phone || null });
    db.prepare(`UPDATE waitlist SET customer_id = @keepId, customer_name = @name, customer_phone = @phone
      WHERE customer_id = @goneId OR (customer_id IS NULL AND customer_phone = @gonePhone)`)
      .run({ keepId, goneId, name: kept.name, phone: pick('phone'), gonePhone: gone.phone || null });
    for (const side of ['$.before.customer_id', '$.after.customer_id']) {
      db.prepare('UPDATE visit_events SET data = json_set(data, @side, @keepId) WHERE json_extract(data, @side) = @goneId')
        .run({ side, keepId, goneId });
    }
    db.prepare('INSERT OR IGNORE INTO prepaid_people (prepaid_id, customer_id) SELECT prepaid_id, ? FROM prepaid_people WHERE customer_id = ?')
      .run(keepId, goneId);
    db.prepare('DELETE FROM prepaid_people WHERE customer_id = ?').run(goneId);
    // The holder is not also someone it is shared with.
    db.prepare('DELETE FROM prepaid_people WHERE customer_id = ? AND prepaid_id IN (SELECT id FROM prepaid WHERE customer_id = ?)')
      .run(keepId, keepId);
    mergeHealth(keepId, goneId);

    db.prepare(`UPDATE customers SET phone = ?, country_code = ?, email = ?, address = ?, gstin = ?, customer_state_code = ?,
        preferred_stylist_id = ?, notes = ?, updated_at = ?, no_follow_up = ?,
        loyalty_points = (SELECT COALESCE(SUM(points), 0) FROM loyalty_ledger WHERE customer_id = customers.id)
      WHERE id = ?`).run(
      pick('phone'), kept.phone ? kept.country_code : gone.country_code, pick('email'), pick('address'), taxed.gstin,
      taxed.customer_state_code || (taxed.gstin ? null : gone.customer_state_code) || null, pick('preferred_stylist_id'), both(kept.notes, gone.notes), now(), kept.no_follow_up || gone.no_follow_up, keepId,
    );
    db.prepare('DELETE FROM customers WHERE id = ?').run(goneId);
    // Ids only: the log cannot be changed, so a name in it could never be erased.
    audit({ userId, action: 'client.merged', entity: 'customer', entityId: keepId, after: { merged_id: goneId } });
    return { client: cardClient(liveClient(keepId), true) };
  });
}
