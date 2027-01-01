/** What reminders, follow-ups and the waitlist share: the record of messages, and dates of business days. */
import type { ClientMessage, MessageKind } from '../../shared/daily-types';
import { dayBoundsInTimezone } from '../../shared/business-date';
import { getDatabase } from '../db';
import { storeContext } from './store-context';
import { fail } from './visit-errors';

const DAY_MS = 86_400_000;

export const addDays = (date: string, days: number) => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** `[start, end)` of a business day, as instants are stored. */
export function dayBounds(date: string): [string, string] {
  const ctx = storeContext();
  const [start, end] = dayBoundsInTimezone(date, ctx.timezone, ctx.businessDayStart)
    .map((sql) => new Date(`${sql.replace(' ', 'T')}Z`).toISOString());
  return [start, end];
}

export function readDate(value: unknown): string {
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) fail('Dates must be in the form YYYY-MM-DD');
  return value as string;
}

export function readInstant(value: unknown, name: string): string {
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)
    ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? fail(`${name} must be a date and time with its time zone`) : new Date(ms).toISOString();
}

const MESSAGE = `SELECT m.id, m.kind, m.how, m.at, u.name AS by_name, m.for_start, m.customer_id, m.appointment_id, m.waitlist_id
  FROM client_messages m LEFT JOIN users u ON u.id = m.created_by`;

type Owner = 'customer_id' | 'appointment_id' | 'waitlist_id';
type Row = ClientMessage & Record<Owner, string | null>;

const present = ({ id, kind, how, at, by_name, for_start }: Row): ClientMessage => ({ id, kind, how, at, by_name, for_start });

export const getMessage = (id: string): ClientMessage | null => {
  const row = getDatabase().prepare(`${MESSAGE} WHERE m.id = ?`).get(id) as Row | undefined;
  return row ? present(row) : null;
};

/** The newest message of a kind for each of these, in one query. `join` narrows which count. */
export function newestMessages(kind: MessageKind, owner: Owner, ids: string[], join = ''): Map<string, ClientMessage> {
  const rows = getDatabase().prepare(`${MESSAGE} ${join}
    WHERE m.kind = ? AND m.${owner} IN (SELECT value FROM json_each(?)) ORDER BY m.at, m.rowid`)
    .all(kind, JSON.stringify(ids)) as Row[];
  return new Map(rows.map((row) => [row[owner]!, present(row)]));
}
