/**
 * Allergies and health notes (docs/design/repeat-visits.md 1.1). They sit in their own table, so that no
 * read of `customers` returns them, and nothing but the id is ever logged.
 */
import type { ClientAlert, ClientErrorCode, ClientHealth } from '../../shared/client-types';
import { getDatabase, now, withTxn } from '../db';
import { audit } from './audit';
import { PEOPLE } from './staff';
import { object, text } from './visit-draft';
import { BookingError, fail } from './visit-errors';

const MAX_NOTE = 1000;

export const refuse = (code: ClientErrorCode, message: string, status = 409): never => {
  throw new BookingError({ code }, message, status);
};

/** The card, unless it does not exist or was erased. */
export function liveClient(id: string): any {
  const client = getDatabase().prepare('SELECT * FROM customers WHERE id = ?').get(id) as any;
  if (!client) fail('Customer not found', 404);
  if (client.erased_at) refuse('erased', 'This client has been erased');
  return client;
}

export function readHealth(customerId: string): ClientHealth {
  const row = getDatabase().prepare(`SELECT h.allergies, h.health_notes, h.guardian_name, h.consent_at, h.consent_by,
      p.name AS consent_by_name, h.withdrawn_at, h.updated_at, h.updated_by
    FROM client_health h LEFT JOIN ${PEOPLE} p ON p.id = h.consent_by WHERE h.customer_id = ?`).get(customerId) as ClientHealth | undefined;
  return row ?? {
    allergies: null, health_notes: null, guardian_name: null, consent_at: null, consent_by: null,
    consent_by_name: null, withdrawn_at: null, updated_at: null, updated_by: null,
  };
}

/** Of those who have allergies or health notes. */
export function alertsOf(customerIds: string[]): Map<string, ClientAlert> {
  const rows = getDatabase().prepare(`SELECT customer_id, allergies, health_notes FROM client_health
    WHERE customer_id IN (SELECT value FROM json_each(?)) AND (allergies IS NOT NULL OR health_notes IS NOT NULL)`)
    .all(JSON.stringify(customerIds)) as (ClientAlert & { customer_id: string })[];
  return new Map(rows.map(({ customer_id, ...alert }) => [customer_id, alert]));
}

export function needConsent(customerId: string): void {
  if (!readHealth(customerId).consent_at) refuse('consent_needed', 'Ask the client to agree that we keep this, then save it on the health tab');
}

export function saveHealth(customerId: string, input: unknown, userId: string) {
  const body = object(input);
  withTxn(() => {
    liveClient(customerId);
    if (body.consent !== true) refuse('consent_needed', 'The client has to agree that we keep this', 400);
    getDatabase().prepare(`INSERT INTO client_health
        (customer_id, allergies, health_notes, guardian_name, consent_at, consent_by, updated_at, updated_by)
      VALUES (@customerId, @allergies, @notes, @guardian, @at, @userId, @at, @userId)
      ON CONFLICT(customer_id) DO UPDATE SET allergies = @allergies, health_notes = @notes, guardian_name = @guardian,
        consent_at = COALESCE(consent_at, @at), consent_by = COALESCE(consent_by, @userId), withdrawn_at = NULL,
        updated_at = @at, updated_by = @userId`).run({
      customerId, userId, at: now(),
      allergies: text(body.allergies, 'Allergies', MAX_NOTE),
      notes: text(body.health_notes, 'Health notes', MAX_NOTE),
      guardian: text(body.guardian_name, 'Guardian name', 200),
    });
    audit({ userId, action: 'health.saved', entity: 'customer', entityId: customerId });
  });
  return { health: readHealth(customerId) };
}

/** Clears what was kept and deletes the patch tests; that it was withdrawn, and when, stays. */
export function withdrawHealth(customerId: string, userId: string) {
  withTxn(() => {
    liveClient(customerId);
    const db = getDatabase();
    db.prepare(`INSERT INTO client_health (customer_id, withdrawn_at, updated_at, updated_by) VALUES (@customerId, @at, @at, @userId)
      ON CONFLICT(customer_id) DO UPDATE SET allergies = NULL, health_notes = NULL, guardian_name = NULL,
        consent_at = NULL, consent_by = NULL, withdrawn_at = @at, updated_at = @at, updated_by = @userId`)
      .run({ customerId, userId, at: now() });
    db.prepare('DELETE FROM patch_tests WHERE customer_id = ?').run(customerId);
    audit({ userId, action: 'health.withdrawn', entity: 'customer', entityId: customerId });
  });
  return { health: readHealth(customerId) };
}
