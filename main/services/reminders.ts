/** Reminders and follow-ups (docs/design/daily-running.md 1). Nothing is sent from here: it lists and records. */
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_MESSAGE_SETTINGS, FOLLOW_UP_DAYS, MAX_MESSAGE_LENGTH, MESSAGE_HOWS, MESSAGE_KINDS,
  type FollowUpReason, type FollowUpRow, type FollowUpsAnswer, type MessageSettings, type RemindersAnswer,
  type ReminderRow, type ReminderState,
} from '../../shared/daily-types';
import { getAllSettings, getDatabase, now, upsertSettings, withTxn } from '../db';
import { liveClient } from './client-health';
import { addDays, dayBounds, daysBetween, getMessage, newestMessages, readDate, readInstant } from './client-messages';
import { PEOPLE } from './staff';
import { storeContext } from './store-context';
import { dateOf, object } from './visit-draft';
import { fail } from './visit-errors';
import { localTime } from './visit-plan';
import { clientRecords, readLines, readRow } from './visit-read';

const MAX_FOLLOW_UPS = 200;
const MISSED_DAYS = 14;
const NOT_BACK_SPAN_DAYS = 365;
const HIDDEN_DAYS = 30;
const OPEN = "('booked', 'confirmed', 'arrived', 'in_service')";

const staffNames = () => new Map((getDatabase().prepare(`SELECT id, name FROM ${PEOPLE} people`).all() as { id: string; name: string }[])
  .map((row) => [row.id, row.name]));

// ── Reminders ────────────────────────────────────────────────────────────────

/** The next day the salon is open, or has bookings all the same. */
function nextBusinessDay(today: string): string {
  const db = getDatabase();
  const closedWeekdays = new Set((db.prepare('SELECT weekday FROM opening_hours WHERE closed = 1').all() as { weekday: number }[])
    .map((row) => row.weekday));
  const closures = db.prepare("SELECT starts_at, ends_at FROM time_blocks WHERE kind = 'closed' AND ends_at > ?")
    .all(new Date().toISOString()) as { starts_at: string; ends_at: string }[];
  const booked = new Set((db.prepare("SELECT DISTINCT business_date AS date FROM appointments WHERE status IN ('booked', 'confirmed') AND business_date > ?")
    .all(today) as { date: string }[]).map((row) => row.date));
  for (let ahead = 1; ahead <= 31; ahead++) {
    const date = addDays(today, ahead);
    const [start, end] = dayBounds(date);
    const closed = closedWeekdays.has(new Date(date).getUTCDay())
      || closures.some((block) => block.starts_at <= start && block.ends_at >= end);
    if (!closed || booked.has(date)) return date;
  }
  return addDays(today, 1);
}

interface VisitToRemind {
  id: string;
  version: number;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  starts_at: string;
  business_date: string;
  status: ReminderRow['status'];
}

export function listReminders(query: Record<string, unknown>): RemindersAnswer {
  const { today, timezone } = storeContext();
  const date = query.date === undefined || query.date === '' ? nextBusinessDay(today) : readDate(query.date);
  const visits = getDatabase().prepare(`SELECT a.id, a.version, c.id AS customer_id, COALESCE(c.name, a.customer_name) AS customer_name,
      CASE WHEN c.id IS NULL THEN a.customer_phone ELSE c.phone END AS customer_phone, a.starts_at, a.business_date, a.status
    FROM appointments a LEFT JOIN customers c ON c.id = a.customer_id
    WHERE a.business_date = ? AND a.status IN ('booked', 'confirmed') ORDER BY a.starts_at, a.created_at`).all(date) as VisitToRemind[];
  const ids = visits.map((visit) => visit.id);
  const lines = readLines(ids);
  const people = staffNames();
  const records = clientRecords(visits.flatMap((visit) => visit.customer_id ?? []));
  // A record counts only for the start it was made for, so a moved visit is to be reminded again.
  const messages = newestMessages('reminder', 'appointment_id', ids,
    'JOIN appointments a ON a.id = m.appointment_id AND a.starts_at = m.for_start');

  const rows = visits.map((visit): ReminderRow => {
    const message = messages.get(visit.id) ?? null;
    const state: ReminderState = visit.status === 'confirmed' ? 'confirmed'
      : Date.parse(visit.starts_at) <= Date.now() ? 'past'
        : message ? 'reminded' : !visit.customer_phone ? 'no_phone' : 'to_remind';
    const own = lines.get(visit.id)!;
    const { id, ...rest } = visit;
    return {
      ...rest,
      appointment_id: id,
      local_start: localTime(visit.starts_at, timezone),
      services: own.map((line) => line.name),
      staff_names: [...new Set(own.flatMap((line) => (line.staff_id && people.get(line.staff_id)) || []))],
      state,
      message,
      no_shows: (visit.customer_id && records.get(visit.customer_id)?.no_shows) || 0,
    };
  });
  return { date, today, tomorrow: addDays(today, 1), rows, to_remind: rows.filter((row) => row.state === 'to_remind').length };
}

// ── The record ───────────────────────────────────────────────────────────────

/** Who and what a record is about, checked against its kind. */
function reference(body: any) {
  const none = { customer_id: null as string | null, appointment_id: null as string | null, waitlist_id: null as string | null, for_start: null as string | null };
  const id = (key: string): string => (typeof body[key] === 'string' && body[key] ? body[key] : fail(`${key} is required`));
  if (body.kind === 'reminder') {
    const row = readRow(id('appointment_id'));
    if (row.status !== 'booked' && row.status !== 'confirmed') fail('This appointment needs no reminder', 409);
    return { ...none, customer_id: row.customer_id, appointment_id: row.id, for_start: row.starts_at };
  }
  if (body.kind === 'follow_up') {
    const client = liveClient(id('customer_id'));
    if (client.no_follow_up) fail('This client is not to be followed up', 409);
    return { ...none, customer_id: client.id as string };
  }
  const entry = getDatabase().prepare('SELECT id, customer_id, status FROM waitlist WHERE id = ?').get(id('waitlist_id')) as
    { id: string; customer_id: string | null; status: string } | undefined;
  if (!entry) return fail('Waitlist entry not found', 404);
  if (entry.status !== 'waiting') fail('This entry is no longer waiting', 409);
  const forStart = body.for_start === undefined || body.for_start === null ? null : readInstant(body.for_start, 'for_start');
  return { ...none, customer_id: entry.customer_id, waitlist_id: entry.id, for_start: forStart };
}

export function recordMessage(input: unknown, userId: string) {
  const body = object(input);
  if (!MESSAGE_KINDS.includes(body.kind)) fail(`kind must be one of: ${MESSAGE_KINDS.join(', ')}`);
  if (!MESSAGE_HOWS.includes(body.how)) fail(`how must be one of: ${MESSAGE_HOWS.join(', ')}`);
  const id = randomUUID();
  withTxn(() => {
    getDatabase().prepare(`INSERT INTO client_messages
        (id, kind, how, customer_id, appointment_id, waitlist_id, for_start, business_date, at, created_by)
      VALUES (@id, @kind, @how, @customer_id, @appointment_id, @waitlist_id, @for_start, @business_date, @at, @userId)`)
      .run({ id, kind: body.kind, how: body.how, ...reference(body), business_date: storeContext().today, at: now(), userId });
  });
  return { message: getMessage(id)! };
}

export function removeMessage(id: string) {
  return withTxn(() => {
    const db = getDatabase();
    const row = db.prepare('SELECT business_date FROM client_messages WHERE id = ?').get(id) as { business_date: string } | undefined;
    if (!row) fail('Record not found', 404);
    if (row!.business_date !== storeContext().today) fail('This can only be undone on the same day', 409);
    const message = getMessage(id)!;
    db.prepare('DELETE FROM client_messages WHERE id = ?').run(id);
    return { message };
  });
}

// ── Follow-ups ───────────────────────────────────────────────────────────────

interface Candidate {
  id: string;
  name: string;
  phone: string;
  last_id: string | null;
  last_at: string | null;
  last_date: string | null;
  status: string | null;
  cancel_reason: string | null;
  done_id: string | null;
  done_at: string | null;
  done_date: string | null;
  ticket_id: number | null;
  ticket_at: string | null;
  followed: string | null;
}

/**
 * Clients who could be followed up: with a phone, nothing open and not waiting, with their newest visit that is over,
 * their newest visit that was done, and their newest paid ticket that belongs to no visit.
 */
const CANDIDATES = `
  WITH client AS MATERIALIZED (
    SELECT id, name, phone FROM customers WHERE erased_at IS NULL AND no_follow_up = 0 AND phone IS NOT NULL AND phone != ''
  ),
  theirs AS MATERIALIZED (
    SELECT c.id AS client, a.id, a.starts_at, a.business_date, a.status, a.cancel_reason
    FROM appointments a JOIN client c ON c.id = a.customer_id
    UNION ALL
    SELECT c.id, a.id, a.starts_at, a.business_date, a.status, a.cancel_reason
    FROM appointments a JOIN client c ON c.phone = a.customer_phone WHERE a.customer_id IS NULL
  ),
  over AS (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY client ORDER BY starts_at DESC, id) AS place FROM theirs WHERE status NOT IN ${OPEN}
  ),
  done AS (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY client ORDER BY starts_at DESC, id) AS place FROM theirs WHERE status = 'done'
  ),
  ticket AS (
    SELECT o.customer_id AS client, o.id, strftime('%Y-%m-%dT%H:%M:%fZ', o.created_at) AS at,
      ROW_NUMBER() OVER (PARTITION BY o.customer_id ORDER BY o.created_at DESC, o.id DESC) AS place
    FROM orders o
    WHERE o.customer_id IS NOT NULL AND o.status != 'cancelled'
      AND o.id IN (SELECT order_id FROM bills WHERE payment_status = 'paid')
      AND o.id NOT IN (SELECT order_id FROM appointments WHERE order_id IS NOT NULL)
      AND o.id NOT IN (SELECT i.order_id FROM appointment_services l JOIN order_items i ON i.id = l.order_item_id)
  )
  SELECT c.id, c.name, c.phone, v.id AS last_id, v.starts_at AS last_at, v.business_date AS last_date, v.status, v.cancel_reason,
    d.id AS done_id, d.starts_at AS done_at, d.business_date AS done_date, t.id AS ticket_id, t.at AS ticket_at,
    (SELECT MAX(m.business_date) FROM client_messages m WHERE m.customer_id = c.id AND m.kind = 'follow_up') AS followed
  FROM client c
  LEFT JOIN over v ON v.client = c.id AND v.place = 1
  LEFT JOIN done d ON d.client = c.id AND d.place = 1
  LEFT JOIN ticket t ON t.client = c.id AND t.place = 1
  WHERE (v.id IS NOT NULL OR t.id IS NOT NULL)
    AND c.id NOT IN (SELECT client FROM theirs WHERE status IN ${OPEN} AND business_date >= @today)
    AND c.id NOT IN (SELECT customer_id FROM waitlist WHERE status = 'waiting' AND date_to >= @today AND customer_id IS NOT NULL)
    AND c.phone NOT IN (SELECT customer_phone FROM waitlist
      WHERE status = 'waiting' AND date_to >= @today AND customer_id IS NULL AND customer_phone IS NOT NULL)`;

interface Found {
  client: Candidate;
  reason: FollowUpReason;
  date: string;
  visit: string | null;
  ticket: number | null;
}

function judge(client: Candidate, today: string, days: number, settings: Parameters<typeof dateOf>[1]): Found | null {
  const { last_id, last_at, last_date, status, cancel_reason, done_id, done_at, done_date, ticket_id, ticket_at } = client;
  const missed = status === 'no_show'
    || (status === 'cancelled' && ['client_cancelled', 'late_cancel', 'client_left'].includes(cancel_reason!));
  // Someone who came after a no-show has not missed out.
  if (missed && !(ticket_at && ticket_at > last_at!) && daysBetween(last_date!, today) <= MISSED_DAYS) {
    return { client, reason: 'missed', date: last_date!, visit: last_id, ticket: null };
  }
  const byTicket = !!ticket_at && (!done_at || ticket_at > done_at);
  const date = byTicket ? dateOf(ticket_at!, settings) : done_date;
  const ago = date ? daysBetween(date, today) : -1;
  if (ago < days || ago > days + NOT_BACK_SPAN_DAYS) return null;
  return { client, reason: 'not_back', date: date!, visit: byTicket ? null : done_id, ticket: byTicket ? ticket_id : null };
}

/** Services and the person of each visit or ticket, by its id. */
function workOf(found: Found[]) {
  const people = staffNames();
  const lines = readLines(found.flatMap((row) => row.visit ?? []));
  const items = getDatabase().prepare(`SELECT i.order_id, i.product_name AS name, i.performed_by_user_id AS staff_id
    FROM order_items i LEFT JOIN products p ON p.id = i.product_id
    WHERE i.order_id IN (SELECT value FROM json_each(?)) AND i.status != 'cancelled' AND p.kind IS NOT 'retail' ORDER BY i.id`)
    .all(JSON.stringify(found.flatMap((row) => row.ticket ?? []))) as { order_id: number; name: string; staff_id: string | null }[];
  return (row: Found) => {
    const own: { name: string; staff_id: string | null }[] = row.visit
      ? lines.get(row.visit)! : items.filter((item) => item.order_id === row.ticket);
    const staffId = own.find((line) => line.staff_id)?.staff_id;
    return { services: own.map((line) => line.name), staff_name: (staffId && people.get(staffId)) || null };
  };
}

export function listFollowUps(): FollowUpsAnswer {
  const ctx = storeContext();
  const settings = { timezone: ctx.timezone, business_day_start: ctx.businessDayStart };
  const days = messageSettings().follow_up_days;
  const hidden = (followed: string | null) => !!followed && daysBetween(followed, ctx.today) < HIDDEN_DAYS;
  const found = (getDatabase().prepare(CANDIDATES).all({ today: ctx.today }) as Candidate[])
    .flatMap((client) => judge(client, ctx.today, days, settings) ?? [])
    // Those already followed up come last, so that they never push others off the list.
    .sort((a, b) => Number(hidden(a.client.followed)) - Number(hidden(b.client.followed))
      || Number(a.reason !== 'missed') - Number(b.reason !== 'missed')
      || b.date.localeCompare(a.date) || a.client.name.localeCompare(b.client.name))
    .slice(0, MAX_FOLLOW_UPS);
  const work = workOf(found);
  const messages = newestMessages('follow_up', 'customer_id', found.map((row) => row.client.id));
  const rows = found.map((row): FollowUpRow => ({
    customer_id: row.client.id,
    customer_name: row.client.name,
    customer_phone: row.client.phone,
    reason: row.reason,
    last_date: row.date,
    ...work(row),
    message: messages.get(row.client.id) ?? null,
    hidden: hidden(row.client.followed),
  }));
  return { rows, days };
}

export function setNoFollowUp(customerId: string, input: unknown) {
  const { value } = object(input);
  if (typeof value !== 'boolean') fail('value must be true or false');
  withTxn(() => {
    liveClient(customerId);
    getDatabase().prepare('UPDATE customers SET no_follow_up = ?, updated_at = ? WHERE id = ?').run(value ? 1 : 0, now(), customerId);
  });
  return { no_follow_up: value as boolean };
}

// ── Settings ─────────────────────────────────────────────────────────────────

const TEXT_KEYS = ['reminder_text', 'follow_up_text', 'waitlist_text'] as const;
const storedKey = (key: (typeof TEXT_KEYS)[number]) => `message_${key}`;

/** Written only here, so that the general settings cannot skip the checks. */
export const MESSAGE_SETTING_KEYS: readonly string[] = [...TEXT_KEYS.map(storedKey), 'follow_up_days'];

export function messageSettings(): MessageSettings {
  const saved = getAllSettings();
  const days = Number(saved.follow_up_days || NaN);
  return {
    reminder_text: saved.message_reminder_text ?? '',
    follow_up_text: saved.message_follow_up_text ?? '',
    waitlist_text: saved.message_waitlist_text ?? '',
    follow_up_days: Number.isInteger(days) && days >= FOLLOW_UP_DAYS.min && days <= FOLLOW_UP_DAYS.max
      ? days : DEFAULT_MESSAGE_SETTINGS.follow_up_days,
  };
}

export function saveMessageSettings(input: unknown) {
  const body = object(input);
  const save: Record<string, string> = {};
  for (const key of TEXT_KEYS) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'string') fail('Texts must be text');
    const trimmed = body[key].trim();
    if (trimmed.length > MAX_MESSAGE_LENGTH) fail(`Use at most ${MAX_MESSAGE_LENGTH} characters`);
    save[storedKey(key)] = trimmed;
  }
  const days = body.follow_up_days;
  if (days !== undefined) {
    if (!Number.isInteger(days) || days < FOLLOW_UP_DAYS.min || days > FOLLOW_UP_DAYS.max) {
      fail(`Enter ${FOLLOW_UP_DAYS.min} to ${FOLLOW_UP_DAYS.max} days`);
    }
    save.follow_up_days = String(days);
  }
  withTxn(() => upsertSettings(save));
  return { settings: messageSettings() };
}
