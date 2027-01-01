/**
 * The appointment book (docs/design/scheduler.md 3): booking and changing visits. A visit has one line per
 * service. Start times are stored as UTC instants; the API takes and also returns them as wall time in the
 * store's time zone, so a device in another zone books the same slot. The other parts are in `visit-*.ts`.
 */
import { getDatabase, getSettingValue, now, withTxn } from '../db';
import { normalizeOptionalPhone } from '../lib/phone';
import { StaleError } from './schedule';
import { acceptClashes, dateOf, draftVisit, object, text, type Others } from './visit-draft';
import { BookingError, fail } from './visit-errors';
import { addEvent, snapshot } from './visit-events';
import { readGroup } from './visit-group';
import { clientEnd, type StoredLine } from './visit-plan';
import { getVisit, readRow, type VisitRow } from './visit-read';
import { followSaved } from './visit-ticket';
import type { ScheduleData } from '../../shared/scheduling-types';

export { checkOutAppointment } from './appointment-checkout';
export { checkAppointment } from './visit-draft';
export { listAppointments } from './visit-read';
export { setAppointmentStatus } from './visit-status';

function e164(value: unknown): string | null {
  const phone = normalizeOptionalPhone(value, getSettingValue('country') || '');
  if (!phone.valid) fail(phone.error!);
  return phone.e164;
}

export function readCustomer(body: any, old?: VisitRow) {
  const pick = (key: 'customer_id' | 'customer_name' | 'customer_phone') => (body[key] === undefined ? old?.[key] : body[key]);
  const id = pick('customer_id') || null;
  if (id && id !== old?.customer_id) {
    const customer = typeof id === 'string'
      ? getDatabase().prepare('SELECT id, name, phone FROM customers WHERE id = ?').get(id) as { id: string; name: string; phone: string | null } | undefined
      : undefined;
    if (!customer) return fail('Customer not found');
    // Numbers saved before v2 may not be in international form.
    const phone = normalizeOptionalPhone(customer.phone, getSettingValue('country') || '');
    return { customer_id: customer.id, customer_name: customer.name, customer_phone: phone.e164 };
  }
  if (id) return { customer_id: old!.customer_id, customer_name: old!.customer_name, customer_phone: old!.customer_phone };
  const name = text(pick('customer_name'), 'Customer name', 200);
  if (!name) return fail('Customer name is required');
  return { customer_id: null, customer_name: name, customer_phone: e164(pick('customer_phone')) };
}

export function writeLines(visitId: string, lines: StoredLine[], saved: StoredLine[]): void {
  const db = getDatabase();
  const remove = db.prepare("UPDATE appointment_services SET status = 'removed' WHERE id = ?");
  for (const line of saved) if (!lines.some((kept) => kept.id === line.id)) remove.run(line.id);
  // Service and progress of a saved line never change here; its price only as planLines() allows.
  const write = db.prepare(`INSERT INTO appointment_services (id, appointment_id, sort_order, product_id, name, price, service_minutes,
      staff_id, requested, resource_id, starts_at, duration, processing, finishing, cleanup, status, started_at, done_at, order_item_id)
    VALUES (@id, @visitId, @sort_order, @service_id, @name, @price, @service_minutes,
      @staff_id, @requested, @resource_id, @starts_at, @duration, @processing, @finishing, @cleanup, @status, @started_at, @done_at, @order_item_id)
    ON CONFLICT (id) DO UPDATE SET sort_order = @sort_order, price = @price, service_minutes = @service_minutes, staff_id = @staff_id, requested = @requested, resource_id = @resource_id,
      starts_at = @starts_at, duration = @duration, processing = @processing, finishing = @finishing, cleanup = @cleanup`);
  lines.forEach((line, sort_order) => write.run({ ...line, requested: line.requested ? 1 : 0, visitId, sort_order }));
}

/** `starts_at`, length and business day of the visit sum up its lines. */
function summary(lines: StoredLine[], row: VisitRow | undefined, data: ScheduleData) {
  const timed = lines.filter((line) => line.starts_at);
  // A walk-in that has not begun has no times.
  if (!timed.length) {
    return { starts_at: row!.starts_at, duration_minutes: row!.duration_minutes, business_date: row!.business_date };
  }
  const start = Math.min(...timed.map((line) => Date.parse(line.starts_at!)));
  const minutes = Math.round((Math.max(...timed.map(clientEnd)) - start) / 60_000);
  if (minutes < 1 || minutes > 1440) fail('An appointment must take from 1 minute to 24 hours');
  const starts_at = new Date(start).toISOString();
  return { starts_at, duration_minutes: minutes, business_date: dateOf(starts_at, data) };
}

function eventType(saved: StoredLine[], lines: StoredLine[]): string {
  const changes = (field: 'staff_id' | 'starts_at') =>
    lines.some((line) => saved.some((before) => before.id === line.id && before[field] !== line[field]));
  return changes('staff_id') ? 'staff_changed' : changes('starts_at') ? 'moved' : 'changed';
}

/** Creates a visit, or changes what was sent of an existing one. `series` is for services/series.ts; its id is for a new visit. */
export function saveAppointment(input: unknown, userId: string, id?: string, series: { id?: string; others?: Others } = {}) {
  const body = object(input);
  const savedId = withTxn(() => {
    const row = id === undefined ? undefined : readRow(id);
    if (row && (row.status === 'cancelled' || row.status === 'no_show')) fail('Book this appointment again before changing it', 409);
    if (row && body.version !== row.version) throw new StaleError(getVisit(row.id));

    const customer = readCustomer(body, row);
    const notes = body.notes === undefined ? row?.notes ?? null : text(body.notes, 'Notes', 2000);
    const group = readGroup(body, row, userId);
    const draft = draftVisit(body, row, customer.customer_id, series.others);
    if (draft.nobody.length) {
      const line = draft.nobody[0];
      throw new BookingError({ code: 'nobody_free', line }, `Nobody is free for ${draft.lines[line].name} at this time`);
    }
    const accepted = acceptClashes(body, draft.clashes, userId);

    const before = row ? snapshot(row.id) : null;
    const db = getDatabase();
    const visitId = draft.visit.id;
    group.save();
    const values = { id: visitId, ...customer, notes, group_id: group.group_id, ...summary(draft.lines, row, draft.data), userId, now: now() };
    if (row) {
      db.prepare(`UPDATE appointments SET customer_id = @customer_id, customer_name = @customer_name, customer_phone = @customer_phone,
        starts_at = @starts_at, duration_minutes = @duration_minutes, business_date = @business_date, notes = @notes,
        version = version + 1, updated_at = @now WHERE id = @id`).run(values);
    } else {
      db.prepare(`INSERT INTO appointments (id, customer_id, customer_name, customer_phone, starts_at, duration_minutes, business_date,
          status, notes, group_id, series_id, created_by, created_at, updated_at)
        VALUES (@id, @customer_id, @customer_name, @customer_phone, @starts_at, @duration_minutes, @business_date,
          'booked', @notes, @group_id, @series_id, @userId, @now, @now)`).run({ ...values, series_id: series.id ?? null });
    }
    writeLines(visitId, draft.lines, draft.saved);
    // Booked from the waitlist; two people cannot book the same entry.
    if (!row && body.waitlist_id && !db.prepare(`UPDATE waitlist SET status = 'booked', appointment_id = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND status = 'waiting'`).run(visitId, values.now, String(body.waitlist_id)).changes) {
      throw new BookingError({ code: 'waitlist_taken' }, 'This waitlist entry is no longer waiting');
    }
    if (row) followSaved(visitId, row, draft.saved, draft.lines, userId);
    addEvent(visitId, userId, row ? eventType(draft.saved, draft.lines) : 'created', { data: { before, after: snapshot(visitId) } });
    if (accepted) addEvent(visitId, userId, accepted.type, { reason: accepted.reason, data: accepted.data });
    return visitId;
  });
  return getVisit(savedId);
}
