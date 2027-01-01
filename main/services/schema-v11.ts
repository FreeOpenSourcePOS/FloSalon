/**
 * v11: repeat bookings, the waitlist, and a record of reminders and follow-ups. See docs/design/daily-running.md 4.
 * Only additions. db.ts runs this in one transaction, with foreign keys off.
 */
import type Database from 'better-sqlite3';
import { MESSAGE_HOWS, MESSAGE_KINDS, WAITLIST_STATUSES } from '../../shared/daily-types';

const oneOf = (column: string, values: readonly string[]) => `CHECK (${column} IN (${values.map((value) => `'${value}'`).join()}))`;

export function migrateToV11(db: Database.Database): void {
  const addColumn = (table: string, column: string, definition: string) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((existing) => existing.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  // Clients are not referenced by a foreign key anywhere, so not here either.
  db.exec(`
    CREATE TABLE IF NOT EXISTS appointment_series (
      id TEXT PRIMARY KEY,
      every_weeks INTEGER NOT NULL CHECK (every_weeks > 0),
      created_by TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS waitlist (
      id TEXT PRIMARY KEY,
      customer_id TEXT,
      customer_name TEXT NOT NULL,
      customer_phone TEXT,
      service_ids TEXT NOT NULL,
      staff_id TEXT,
      date_from TEXT NOT NULL,
      date_to TEXT NOT NULL,
      time_from TEXT,
      time_to TEXT,
      note TEXT,
      status TEXT NOT NULL DEFAULT 'waiting' ${oneOf('status', WAITLIST_STATUSES)},
      appointment_id TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK (date_to >= date_from),
      CHECK ((time_from IS NULL) = (time_to IS NULL)),
      FOREIGN KEY (staff_id) REFERENCES staff(id),
      FOREIGN KEY (appointment_id) REFERENCES appointments(id)
    );
    CREATE INDEX IF NOT EXISTS idx_waitlist_status ON waitlist(status, created_at);
    -- FloSalon opens WhatsApp or notes a call; it never knows whether a message was sent.
    CREATE TABLE IF NOT EXISTS client_messages (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL ${oneOf('kind', MESSAGE_KINDS)},
      how TEXT NOT NULL ${oneOf('how', MESSAGE_HOWS)},
      customer_id TEXT,
      appointment_id TEXT,
      waitlist_id TEXT,
      for_start TEXT,
      business_date TEXT NOT NULL,
      at TEXT NOT NULL,
      created_by TEXT,
      FOREIGN KEY (appointment_id) REFERENCES appointments(id),
      FOREIGN KEY (waitlist_id) REFERENCES waitlist(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_client_messages_visit ON client_messages(appointment_id, at);
    CREATE INDEX IF NOT EXISTS idx_client_messages_client ON client_messages(customer_id, kind, at);
    CREATE INDEX IF NOT EXISTS idx_client_messages_waitlist ON client_messages(waitlist_id, at);
  `);
  addColumn('appointments', 'series_id', 'TEXT REFERENCES appointment_series(id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_appointments_series ON appointments(series_id, starts_at) WHERE series_id IS NOT NULL');
  addColumn('customers', 'no_follow_up', 'INTEGER NOT NULL DEFAULT 0');
  db.prepare("UPDATE settings SET value = '11' WHERE key = 'schema_version'").run();
}
