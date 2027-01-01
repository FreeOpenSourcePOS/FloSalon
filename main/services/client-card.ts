/**
 * The client card (docs/design/repeat-visits.md 1). Without `records.view-all` only their own lines are read,
 * and no amounts. What is held prepaid is not here: the screen asks `/api/prepaid` for it.
 */
import {
  CARD_VISITS_PAGE, type CardClient, type CardVisit, type CardVisitsAnswer, type ClientAlertsAnswer, type ClientCard,
  type ClientSpending,
} from '../../shared/client-types';
import { businessDateForInstant } from '../../shared/business-date';
import { PACKAGE_METHOD, VOUCHER_METHOD } from '../../shared/prepaid-types';
import { getDatabase, parseDbTimestamp } from '../db';
import { hasPermission } from './authorization';
import { readHealth } from './client-health';
import { formulasOf } from './formulas';
import { pointsWallet } from './loyalty';
import { patchStatus, patchTestsOf, patchWarnings } from './patch-tests';
import { PEOPLE } from './staff';
import { storeContext } from './store-context';
import { fail } from './visit-errors';
import { ticketsOf } from './visit-read';
import { seesAll } from './visibility';

const findClient = (id: string): any => getDatabase().prepare('SELECT * FROM customers WHERE id = ?').get(id) ?? fail('Customer not found', 404);

export function cardClient(row: any, full: boolean): CardClient {
  const { id, name, phone, notes, email, address, gstin, created_at, erased_at } = row;
  const no_follow_up = !!row.no_follow_up;
  return { id, name, phone, notes, ...(full ? { email, address, gstin, created_at, erased_at, no_follow_up } : {}) };
}

/** One row per visit or ticket: `at` is its instant, `ref` the appointment's or the ticket's id. */
interface Row { kind: 'visit' | 'ticket'; ref: string; at: string }

const HISTORY = "a.status IN ('arrived', 'in_service', 'done')";
const AHEAD = "a.status IN ('booked', 'confirmed') AND a.business_date >= @today";

/** Their visits, newest first; with `staff`, only those with their own work. */
const visitRows = (where: string) => `SELECT 'visit' AS kind, a.id AS ref, a.starts_at AS at FROM appointments a
  WHERE a.customer_id = @client AND ${where} AND (@staff IS NULL OR EXISTS (SELECT 1 FROM appointment_services l
    WHERE l.appointment_id = a.id AND l.staff_id = @staff AND l.status != 'removed'))`;

/** Tickets of theirs that belong to no appointment. */
const TICKET_ROWS = `SELECT 'ticket' AS kind, CAST(o.id AS TEXT) AS ref, strftime('%Y-%m-%dT%H:%M:%fZ', o.created_at) AS at FROM orders o
  WHERE o.customer_id = @client AND o.status != 'cancelled'
    AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.order_id = o.id)
    AND NOT EXISTS (SELECT 1 FROM appointment_services l JOIN order_items i ON i.id = l.order_item_id WHERE i.order_id = o.id)
    AND (@staff IS NULL OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.performed_by_user_id = @staff
      AND i.status != 'cancelled'))`;

interface Item {
  id: number; order_id: number; product_name: string; quantity: number; total: number; performed_by_user_id: string | null;
  kind: string | null;
}

function present(rows: Row[], customerId: string, staff: string | null): CardVisit[] {
  const db = getDatabase();
  const ctx = storeContext();
  const formulas = formulasOf([customerId]);
  const named = (sql: string) => new Map((db.prepare(sql).all() as { id: string; name: string }[]).map((row) => [row.id, row.name]));
  const people = named(`SELECT id, name FROM ${PEOPLE} people`);
  const resources = named('SELECT id, name FROM resources');
  const nameOf = (id: string | null) => (id && people.get(id)) || null;
  const tickets = ticketsOf(rows.filter((row) => row.kind === 'visit').map((row) => row.ref));
  const itemsOf = (orderIds: number[]) => db.prepare(`SELECT i.id, i.order_id, i.product_name, i.quantity, i.total,
      i.performed_by_user_id, p.kind FROM order_items i LEFT JOIN products p ON p.id = i.product_id
    WHERE i.order_id IN (SELECT value FROM json_each(?)) AND i.status != 'cancelled' ORDER BY i.id`)
    .all(JSON.stringify(orderIds)) as Item[];
  const otherVisits = db.prepare('SELECT order_item_id AS id FROM appointment_services WHERE order_item_id IS NOT NULL AND appointment_id != ?');
  const due = db.prepare('SELECT COALESCE(b.total, o.total) AS total FROM orders o LEFT JOIN bills b ON b.order_id = o.id WHERE o.id = ?');

  return rows.map((row) => {
    const visit = row.kind === 'visit';
    const orderIds = visit ? tickets.get(row.ref)! : [Number(row.ref)];
    let items = itemsOf(orderIds);
    // On a group's ticket, what is another visit's is not this one's.
    const others = new Set(visit ? (otherVisits.all(row.ref) as { id: number }[]).map((item) => item.id) : []);
    const shared = items.some((item) => others.has(item.id));
    items = items.filter((item) => !others.has(item.id));
    // A ticket with everything on it counts as billed, so a discount on the whole bill is in it.
    const amount = shared
      ? items.reduce((sum, item) => sum + item.total, 0)
      : orderIds.reduce((sum, id) => sum + (due.get(id) as { total: number }).total, 0);
    const mine = items.filter((item) => !staff || item.performed_by_user_id === staff);

    const services = visit
      ? (db.prepare(`SELECT name, staff_id, resource_id FROM appointment_services
          WHERE appointment_id = ? AND status != 'removed' AND (@staff IS NULL OR staff_id = @staff) ORDER BY sort_order`)
        .all(row.ref, { staff }) as { name: string; staff_id: string | null; resource_id: string | null }[])
      : mine.filter((item) => item.kind !== 'retail')
        .map((item) => ({ name: item.product_name, staff_id: item.performed_by_user_id, resource_id: null }));
    return {
      appointment_id: visit ? row.ref : null,
      order_id: orderIds[0] ?? null,
      at: row.at,
      business_date: businessDateForInstant({ instant: parseDbTimestamp(row.at), timezone: ctx.timezone, startTime: ctx.businessDayStart }),
      services: services.map(({ name, staff_id, resource_id }) => ({
        name, staff_id, staff_name: nameOf(staff_id), resource_name: (resource_id && resources.get(resource_id)) || null,
      })),
      formulas: visit ? formulas.filter((formula) => formula.appointment_id === row.ref) : [],
      products: mine.filter((item) => item.kind === 'retail').map((item) => ({ name: item.product_name, quantity: item.quantity })),
      // Nothing is owed for a visit until it has a ticket.
      ...(staff || !orderIds.length ? {} : { amount: Math.round(amount * 1000) / 1000 }),
    };
  });
}

const ownWorkOnly = (userId: string) => (seesAll(userId) ? null : userId);

export function clientVisits(customerId: string, userId: string, before?: unknown): CardVisitsAnswer {
  findClient(customerId);
  const staff = ownWorkOnly(userId);
  // The cursor is the last row of the page before: its instant and what it is.
  const [at, key] = typeof before === 'string' && before ? before.split('|') : [];
  const rows = getDatabase().prepare(`SELECT * FROM (${visitRows(HISTORY)} UNION ALL ${TICKET_ROWS})
    WHERE @at IS NULL OR (at, kind || ref) < (@at, @key)
    ORDER BY at DESC, kind || ref DESC LIMIT ${CARD_VISITS_PAGE + 1}`)
    .all({ client: customerId, staff, at: at ?? null, key: key ?? '' }) as Row[];
  const page = rows.slice(0, CARD_VISITS_PAGE);
  const last = page[page.length - 1];
  return {
    visits: present(page, customerId, staff),
    next_before: rows.length > page.length ? `${last.at}|${last.kind}${last.ref}` : null,
  };
}

function spending(customerId: string): ClientSpending {
  const db = getDatabase();
  const { spent } = db.prepare(`SELECT COALESCE(SUM(p.amount), 0) AS spent FROM payments p JOIN bills b ON b.id = p.bill_id
    WHERE b.customer_id = ? AND p.method NOT IN (?, ?)`).get(customerId, VOUCHER_METHOD, PACKAGE_METHOD) as { spent: number };
  const used = db.prepare(`SELECT COALESCE(-SUM(e.sessions), 0) AS sessions, COALESCE(-SUM(e.amount), 0) AS amount FROM prepaid_entries e
    LEFT JOIN order_items i ON i.id = e.order_item_id LEFT JOIN orders o ON o.id = i.order_id LEFT JOIN bills b ON b.id = e.bill_id
    WHERE e.reason IN ('used', 'give_back') AND COALESCE(o.customer_id, b.customer_id) = ?`).get(customerId) as { sessions: number; amount: number };
  return {
    spent: Math.round(spent * 1000) / 1000,
    points: pointsWallet(customerId).balance,
    sessions_used: used.sessions,
    prepaid_used: Math.round(used.amount * 1000) / 1000,
  };
}

export function clientCard(customerId: string, userId: string): ClientCard {
  const row = findClient(customerId);
  const full = seesAll(userId);
  const staff = ownWorkOnly(userId);
  const coming = getDatabase().prepare(`${visitRows(AHEAD)} ORDER BY at`)
    .all({ client: customerId, staff, today: storeContext().today }) as Row[];
  return {
    client: cardClient(row, full),
    coming: present(coming, customerId, staff),
    formulas: formulasOf([customerId]),
    ...(hasPermission(userId, 'health.view')
      ? { health: readHealth(customerId), patch_tests: patchTestsOf(customerId), patch_status: patchStatus(customerId) }
      : {}),
    ...(full ? { spending: spending(customerId) } : {}),
  };
}

export function clientAlerts(customerId: string, query: Record<string, unknown>): ClientAlertsAnswer {
  findClient(customerId);
  const { date } = query;
  if (date !== undefined && date !== '' && !(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)))) {
    fail('Dates must be in the form YYYY-MM-DD');
  }
  const services = typeof query.service_ids === 'string' ? query.service_ids.split(',').filter(Boolean) : [];
  const { allergies, health_notes } = readHealth(customerId);
  return { alert: { allergies, health_notes }, patch_tests: patchWarnings(customerId, services, (date as string) || undefined) };
}
