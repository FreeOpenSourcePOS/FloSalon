/**
 * Visits as the API answers them. Everything for a list is read in a fixed number of queries,
 * whatever the number of visits.
 */
import { getDatabase } from '../db';
import { dayBoundsInTimezone } from '../../shared/business-date';
import type { VisitClientExtras } from '../../shared/client-types';
import type { SeriesPlace } from '../../shared/daily-types';
import { checkVisit, visitStage } from '../../shared/scheduling';
import {
  VISIT_STATUSES, type BillFacts, type ClashType, type Visit, type VisitStatus,
} from '../../shared/scheduling-types';
import { alertsOf } from './client-health';
import { lastFormulas } from './formulas';
import { patchWarningsOf } from './patch-tests';
import { scheduleData } from './schedule';
import { PEOPLE } from './staff';
import { storeContext } from './store-context';
import { fail } from './visit-errors';
import { clientEnd, localTime, type StoredLine } from './visit-plan';
import { ownVisit } from './visibility';

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 92;
const SEARCH_LIMIT = 50;

/** Clashes a booking can only have on purpose do not call for attention. */
const ON_PURPOSE: ClashType[] = ['staff_busy', 'cleanup_only', 'client_busy'];
const OPEN: VisitStatus[] = ['booked', 'confirmed', 'arrived', 'in_service'];

/** Customer details come from the customer while it exists, else from the copy made when booking. */
const SELECT = `
  SELECT a.id, c.id AS customer_id, COALESCE(c.name, a.customer_name) AS customer_name,
    CASE WHEN c.id IS NULL THEN a.customer_phone ELSE c.phone END AS customer_phone, c.notes AS customer_notes,
    a.starts_at, a.duration_minutes, a.business_date, a.status, a.source, a.token, a.group_id, a.series_id, g.one_ticket,
    g.payer_customer_id, a.arrived_at, a.cancel_reason, a.notes, a.order_id, o.order_number,
    a.version, a.created_by, a.created_at, a.updated_at
  FROM appointments a
  LEFT JOIN customers c ON c.id = a.customer_id
  LEFT JOIN orders o ON o.id = a.order_id
  LEFT JOIN appointment_groups g ON g.id = a.group_id`;

export interface VisitRow {
  id: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  customer_notes: string | null;
  starts_at: string;
  duration_minutes: number;
  business_date: string;
  status: VisitStatus;
  source: Visit['source'];
  token: number | null;
  group_id: string | null;
  series_id: string | null;
  one_ticket: number | null;
  payer_customer_id: string | null;
  arrived_at: string | null;
  cancel_reason: string | null;
  notes: string | null;
  order_id: number | null;
  order_number: string | null;
  version: number;
}

export const findRow = (id: string) => getDatabase().prepare(`${SELECT} WHERE a.id = ?`).get(id) as VisitRow | undefined;
export const readRow = (id: string): VisitRow => findRow(id) ?? fail('Appointment not found', 404);

const inList = 'IN (SELECT value FROM json_each(?))';

/** The lines of these visits that are not removed, in order. */
export function readLines(ids: string[]): Map<string, StoredLine[]> {
  const rows = getDatabase().prepare(`SELECT appointment_id, id, product_id AS service_id, name, price, service_minutes, staff_id,
      requested, resource_id, starts_at, duration, processing, finishing, cleanup, status, started_at, done_at, order_item_id
    FROM appointment_services WHERE appointment_id ${inList} AND status != 'removed' ORDER BY appointment_id, sort_order`)
    .all(JSON.stringify(ids)) as (StoredLine & { appointment_id: string })[];
  const byVisit = new Map<string, StoredLine[]>(ids.map((id) => [id, []]));
  for (const { appointment_id, ...line } of rows) byVisit.get(appointment_id)!.push({ ...line, requested: !!line.requested });
  return byVisit;
}

export interface ClientRecord {
  no_shows: number;
  late_cancels: number;
}

export function clientRecords(customerIds: string[]): Map<string, ClientRecord> {
  const rows = getDatabase().prepare(`SELECT customer_id, SUM(status = 'no_show') AS no_shows,
      SUM(status = 'cancelled' AND cancel_reason IS 'late_cancel') AS late_cancels
    FROM appointments WHERE customer_id ${inList} GROUP BY customer_id`)
    .all(JSON.stringify(customerIds)) as (ClientRecord & { customer_id: string })[];
  return new Map(rows.map(({ customer_id, ...record }) => [customer_id, record]));
}

/**
 * The tickets of each visit in `wanted`: the first one, those its lines are on, and those its products
 * went on (kept in the history, as nothing else links a product to a visit).
 */
const TICKETS = `
    SELECT DISTINCT t.visit_id, t.order_id FROM (
      SELECT id AS visit_id, order_id FROM appointments WHERE id IN wanted
      UNION ALL
      SELECT l.appointment_id, i.order_id FROM appointment_services l JOIN order_items i ON i.id = l.order_item_id
        WHERE l.status != 'removed' AND l.appointment_id IN wanted
      UNION ALL
      SELECT e.appointment_id, i.order_id FROM visit_events e JOIN json_each(e.data, '$.items') added
        JOIN order_items i ON i.id = added.value
        WHERE e.type = 'changed' AND i.status != 'cancelled' AND e.appointment_id IN wanted
    ) t JOIN orders o ON o.id = t.order_id AND o.status != 'cancelled'`;

/** Oldest first. */
export function ticketsOf(ids: string[]): Map<string, number[]> {
  const rows = getDatabase().prepare(`WITH wanted AS (SELECT value AS id FROM json_each(?)) ${TICKETS} ORDER BY t.order_id`)
    .all(JSON.stringify(ids)) as { visit_id: string; order_id: number }[];
  const byVisit = new Map<string, number[]>(ids.map((id) => [id, []]));
  for (const { visit_id, order_id } of rows) byVisit.get(visit_id)!.push(order_id);
  return byVisit;
}

export interface SeriesVisit {
  id: string;
  series_id: string;
  starts_at: string;
  status: VisitStatus;
  /** Booked or confirmed, with nothing started and no ticket. */
  open: number;
}

/** All visits of these series, by start. */
export const readSeries = (seriesIds: string[]) => getDatabase().prepare(`
    WITH wanted AS (SELECT id FROM appointments WHERE series_id ${inList})
    SELECT a.id, a.series_id, a.starts_at, a.status, a.status IN ('booked', 'confirmed')
        AND NOT EXISTS (SELECT 1 FROM appointment_services l WHERE l.appointment_id = a.id AND l.status IN ('in_progress', 'done'))
        AND a.id NOT IN (SELECT visit_id FROM (${TICKETS})) AS open
      FROM appointments a WHERE a.id IN wanted ORDER BY a.starts_at, a.id`)
  .all(JSON.stringify(seriesIds)) as SeriesVisit[];

/** Whether "this and later ones" of a visit that starts at `startsAt` includes this one. */
export const isLater = (visit: SeriesVisit, startsAt: string) => !!visit.open && visit.starts_at > startsAt;

function seriesPlaces(rows: VisitRow[]): Map<string, SeriesPlace> {
  const inSeries = rows.filter((row) => row.series_id);
  const bySeries = new Map<string, SeriesVisit[]>(inSeries.map((row) => [row.series_id!, []]));
  for (const visit of readSeries([...bySeries.keys()])) bySeries.get(visit.series_id)!.push(visit);
  return new Map(inSeries.map((row) => {
    const all = bySeries.get(row.series_id!)!;
    const kept = all.filter((visit) => visit.status !== 'cancelled');
    return [row.id, {
      id: row.series_id!,
      position: kept.findIndex((visit) => visit.id === row.id) + 1,
      total: kept.length,
      later: all.filter((visit) => isLater(visit, row.starts_at)).length,
    }];
  }));
}

/** A ticket with no bill yet is all still to pay. */
function billFacts(orderIds: number[]): Map<number, BillFacts[]> {
  const rows = getDatabase().prepare(`SELECT o.id AS order_id, COALESCE(b.total, o.total) AS total, COALESCE(b.paid_amount, 0) AS paid
    FROM orders o LEFT JOIN bills b ON b.order_id = o.id WHERE o.id ${inList}`)
    .all(JSON.stringify(orderIds)) as (BillFacts & { order_id: number })[];
  const byOrder = new Map<number, BillFacts[]>();
  for (const { order_id, ...bill } of rows) byOrder.set(order_id, [...(byOrder.get(order_id) ?? []), bill]);
  return byOrder;
}

/** What is wrong with visits still to come: leave, closed days and changed shifts never move them. */
function attention(rows: VisitRow[], lines: Map<string, StoredLine[]>): Map<string, ClashType[]> {
  const { today } = storeContext();
  const open = rows.filter((row) => OPEN.includes(row.status) && row.business_date >= today);
  const found = new Map<string, ClashType[]>();
  if (!open.length) return found;
  const dates = open.map((row) => row.business_date).sort();
  const data = scheduleData(dates[0], dates[dates.length - 1]);

  // Only visits sharing a resource can make a difference here; comparing everything with everything is slow.
  const byResource = new Map<string, Visit[]>();
  for (const visit of data.visits) {
    for (const line of visit.lines) {
      if (line.resource_id) byResource.set(line.resource_id, [...(byResource.get(line.resource_id) ?? []), visit]);
    }
  }
  const byId = new Map(data.visits.map((visit) => [visit.id, visit]));
  const at = new Date();
  for (const row of open) {
    const visit = byId.get(row.id);
    if (!visit) continue;
    const others = new Set(visit.lines.flatMap((line) => (line.resource_id ? byResource.get(line.resource_id) ?? [] : [])));
    others.delete(visit);
    const { clashes } = checkVisit(visit, { ...data, visits: [visit, ...others] }, at);
    const types = clashes.map((clash) => clash.type).filter((type) => !ON_PURPOSE.includes(type));
    if (lines.get(row.id)!.some((line) => !line.staff_id && line.starts_at)) types.push('staff_unavailable');
    if (types.length) found.set(row.id, [...new Set(types)]);
  }
  return found;
}

/**
 * Whoever may read visits (`appointments.use`) has `health.view`, so each carries the client's alert; a test
 * holds the two permissions together.
 */
export function presentVisits(rows: VisitRow[]) {
  const db = getDatabase();
  const { timezone } = storeContext();
  const lines = readLines(rows.map((row) => row.id));
  const named = (sql: string) => new Map((db.prepare(sql).all() as { id: string; name: string }[]).map((row) => [row.id, row.name]));
  const people = named(`SELECT id, name FROM ${PEOPLE} people`);
  const resources = named('SELECT id, name FROM resources');
  const needs = attention(rows, lines);
  const tickets = ticketsOf(rows.map((row) => row.id));
  const bills = billFacts([...tickets.values()].flat());
  const series = seriesPlaces(rows);
  const records = clientRecords(rows.flatMap((row) => row.customer_id ?? []));
  const alerts = alertsOf(rows.flatMap((row) => row.customer_id ?? []));
  const formulas = lastFormulas(rows.map((row) => ({ ...row, lines: lines.get(row.id)! })));
  // Only a service still to be done needs the warning.
  const checked = rows.filter((row) => row.customer_id && OPEN.includes(row.status));
  const found = patchWarningsOf(checked.map((row) => ({
    customerId: row.customer_id!,
    serviceIds: lines.get(row.id)!.filter((line) => line.status === 'pending').map((line) => line.service_id),
    date: row.business_date,
  })));
  const warnings = new Map(checked.map((row, index) => [row.id, found[index]]));
  const extras = (row: VisitRow): VisitClientExtras => ({
    patch_warnings: warnings.get(row.id) ?? [],
    client_alert: (row.customer_id && alerts.get(row.customer_id)) || null,
    last_formula: formulas.get(row.id) ?? null,
  });

  const presentLine = (line: StoredLine) => ({
    id: line.id,
    service_id: line.service_id,
    name: line.name,
    price: line.price,
    staff_id: line.staff_id,
    staff_name: (line.staff_id && people.get(line.staff_id)) || null,
    requested: line.requested,
    resource_id: line.resource_id,
    resource_name: (line.resource_id && resources.get(line.resource_id)) || null,
    starts_at: line.starts_at,
    local_start: line.starts_at && localTime(line.starts_at, timezone),
    ends_at: line.starts_at && new Date(clientEnd(line)).toISOString(),
    duration: line.duration,
    processing: line.processing,
    finishing: line.finishing,
    cleanup: line.cleanup,
    status: line.status,
    started_at: line.started_at,
    done_at: line.done_at,
  });

  return rows.map((row) => {
    const all = lines.get(row.id)!.map(presentLine);
    const orderIds = tickets.get(row.id)!;
    return {
      id: row.id,
      customer_id: row.customer_id,
      customer_name: row.customer_name,
      customer_phone: row.customer_phone,
      customer_notes: row.customer_notes,
      notes: row.notes,
      lines: all,
      starts_at: row.starts_at,
      ends_at: new Date(Date.parse(row.starts_at) + row.duration_minutes * 60_000).toISOString(),
      local_start: localTime(row.starts_at, timezone),
      business_date: row.business_date,
      duration_minutes: row.duration_minutes,
      visit_status: row.status,
      stage: visitStage(row.status, orderIds.flatMap((id) => bills.get(id)!)),
      source: row.source,
      token: row.token,
      arrived_at: row.arrived_at,
      cancel_reason: row.cancel_reason,
      group_id: row.group_id,
      series: series.get(row.id) ?? null,
      one_ticket: !!row.one_ticket,
      payer_customer_id: row.payer_customer_id,
      order_id: row.order_id,
      order_number: row.order_number,
      order_ids: orderIds,
      version: row.version,
      client_record: (row.customer_id && records.get(row.customer_id)) || null,
      ...extras(row),
      needs_attention: needs.has(row.id),
      attention: needs.get(row.id) ?? [],
    };
  });
}

export type PresentedVisit = ReturnType<typeof presentVisits>[number];

/** With `ownStaffId`, only what that person may read of it. */
export function getVisit(id: string, ownStaffId?: string) {
  const [visit] = presentVisits([readRow(id)]);
  return ownStaffId ? ownVisit(ownStaffId, visit) : visit;
}

function dateParam(value: unknown, fallback: string): string {
  if (value === undefined || value === '') return fallback;
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) fail('Dates must be in the form YYYY-MM-DD');
  return value as string;
}

/** Name, phone, token (`7` or `#7`) or ticket number, over all dates. */
function search(q: string): [string, unknown[]] {
  const like = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;
  const tests = [
    "COALESCE(c.name, a.customer_name) LIKE ? ESCAPE '\\'",
    "o.order_number LIKE ? ESCAPE '\\'",
  ];
  const values: unknown[] = [like(q), like(q)];
  const digits = q.replace(/[\s()+-]/g, '');
  if (/^\d{4,}$/.test(digits)) {
    tests.push('CASE WHEN c.id IS NULL THEN a.customer_phone ELSE c.phone END LIKE ?');
    values.push(like(digits));
  }
  if (/^#?\d{1,4}$/.test(q)) {
    tests.push('a.token = ?');
    values.push(Number(q.replace('#', '')));
  }
  return [`(${tests.join(' OR ')})`, values];
}

/**
 * Visits that start on the business days `start_date` to `end_date` (today when left out), or with `q`
 * the newest matches of any date. `ownStaffId` limits to that person's own; `staff_id` filters.
 */
export function listAppointments(query: Record<string, unknown>, ownStaffId?: string) {
  const ctx = storeContext();
  const from = dateParam(query.start_date, ctx.today);
  const to = dateParam(query.end_date, from);
  if (from > to) fail('start_date must not be after end_date');
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS >= MAX_RANGE_DAYS) fail('The date range is too long');
  const iso = (sql: string) => new Date(`${sql.replace(' ', 'T')}Z`).toISOString();
  const start = iso(dayBoundsInTimezone(from, ctx.timezone, ctx.businessDayStart)[0]);
  const end = iso(dayBoundsInTimezone(to, ctx.timezone, ctx.businessDayStart)[1]);

  const where: string[] = [];
  const values: unknown[] = [];
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '';
  if (q) {
    const [condition, found] = search(q);
    where.push(condition);
    values.push(...found);
  } else {
    where.push('a.starts_at >= ? AND a.starts_at < ?');
    values.push(start, end);
  }
  const staffId = ownStaffId ?? (typeof query.staff_id === 'string' && query.staff_id ? query.staff_id : undefined);
  if (staffId) {
    where.push(`EXISTS (SELECT 1 FROM appointment_services mine
      WHERE mine.appointment_id = a.id AND mine.status != 'removed' AND mine.staff_id = ?)`);
    values.push(staffId);
  }
  if (query.status !== undefined && query.status !== '') {
    if (!VISIT_STATUSES.includes(query.status as VisitStatus)) fail('Invalid status');
    where.push('a.status = ?');
    values.push(query.status);
  }
  const rows = getDatabase()
    .prepare(`${SELECT} WHERE ${where.join(' AND ')}
      ORDER BY ${q ? `a.starts_at DESC LIMIT ${SEARCH_LIMIT}` : 'a.starts_at, a.created_at'}`)
    .all(...values) as VisitRow[];
  const appointments = presentVisits(rows);
  return {
    today: ctx.today, start_date: from, end_date: to,
    starts_at: start, ends_at: end,
    appointments: ownStaffId ? appointments.map((visit) => ownVisit(ownStaffId, visit)) : appointments,
  };
}
