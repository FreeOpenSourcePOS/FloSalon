/**
 * The appointment book. Start times are stored as UTC instants; the API takes and also returns them as
 * wall time in the store's time zone, so a device in another zone books the same slot.
 */
import { randomUUID } from 'node:crypto';
import { getDatabase, getSettingValue, now, withTxn } from '../db';
import { normalizeOptionalPhone } from '../lib/phone';
import { FREES_THE_SLOT, NEXT_STATUS, STYLIST_STATUSES, type AppointmentStatus } from '../../shared/appointments';
import { businessDateForInstant, dayBoundsInTimezone, formatStoreLocalDateTime, instantForLocalTime } from '../../shared/business-date';
import { OrderInputError } from './order-totals';
import { createOrder } from './orders';
import { storeContext } from './store-context';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const MAX_DURATION = 1440;
const MAX_SERVICES = 20;
const MAX_RANGE_DAYS = 92;

interface AppointmentRow {
  id: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  staff_id: string;
  starts_at: string;
  duration_minutes: number;
  status: AppointmentStatus;
  notes: string | null;
  order_id: number | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface BookedService {
  product_id: string;
  name: string;
  duration_minutes: number;
  price: number;
}

const fail = (message: string, status = 400): never => { throw new OrderInputError(message, status); };

/** Customer details come from the customer while it exists, else from the copy made when booking. */
const SELECT = `
  SELECT a.*, c.id AS customer_id, COALESCE(c.name, a.customer_name) AS customer_name,
    CASE WHEN c.id IS NULL THEN a.customer_phone ELSE c.phone END AS customer_phone,
    u.name AS staff_name, o.order_number
  FROM appointments a
  LEFT JOIN customers c ON c.id = a.customer_id
  LEFT JOIN users u ON u.id = a.staff_id
  LEFT JOIN orders o ON o.id = a.order_id`;

function present(row: any) {
  const ctx = storeContext();
  const start = new Date(row.starts_at);
  return {
    ...row,
    ends_at: new Date(start.getTime() + row.duration_minutes * MINUTE_MS).toISOString(),
    local_start: localStart(row.starts_at, ctx.timezone),
    business_date: businessDateForInstant({ instant: start, timezone: ctx.timezone, startTime: ctx.businessDayStart }),
    services: servicesOf(row.id),
  };
}

const localStart = (startsAt: string, timezone: string) =>
  formatStoreLocalDateTime(new Date(startsAt), timezone).slice(0, 16).replace(' ', 'T');

const servicesOf = (id: string) => getDatabase()
  .prepare('SELECT product_id, name, duration_minutes, price FROM appointment_services WHERE appointment_id = ? ORDER BY sort_order')
  .all(id) as BookedService[];

export const getAppointment = (id: string) => present(getDatabase().prepare(`${SELECT} WHERE a.id = ?`).get(id));

function readRow(id: string): AppointmentRow {
  const row = getDatabase().prepare('SELECT * FROM appointments WHERE id = ?').get(id) as AppointmentRow | undefined;
  return row ?? fail('Appointment not found', 404);
}

function dateParam(value: unknown, fallback: string): string {
  if (value === undefined || value === '') return fallback;
  const ms = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) fail('Dates must be in the form YYYY-MM-DD');
  return value as string;
}

/** Appointments that start on the business days `start_date` to `end_date`; today when left out. */
export function listAppointments(query: Record<string, unknown>, staffId?: string) {
  const ctx = storeContext();
  const from = dateParam(query.start_date, ctx.today);
  const to = dateParam(query.end_date, from);
  if (from > to) fail('start_date must not be after end_date');
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS >= MAX_RANGE_DAYS) fail('The date range is too long');
  const start = dayBoundsInTimezone(from, ctx.timezone, ctx.businessDayStart)[0];
  const end = dayBoundsInTimezone(to, ctx.timezone, ctx.businessDayStart)[1];
  const iso = (sql: string) => new Date(`${sql.replace(' ', 'T')}Z`).toISOString();
  const rows = getDatabase()
    .prepare(`${SELECT} WHERE a.starts_at >= ? AND a.starts_at < ? ${staffId ? 'AND a.staff_id = ?' : ''} ORDER BY a.starts_at, a.created_at`)
    .all(iso(start), iso(end), ...(staffId ? [staffId] : []));
  return {
    today: ctx.today, start_date: from, end_date: to,
    starts_at: iso(start), ends_at: iso(end),
    appointments: rows.map(present),
  };
}

function text(value: unknown, name: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail(`${name} must be text`);
  const trimmed = (value as string).trim();
  if (trimmed.length > max) fail(`${name} is too long`);
  return trimmed || null;
}

function e164(value: unknown): string | null {
  const phone = normalizeOptionalPhone(value, getSettingValue('country') || '');
  if (!phone.valid) fail(phone.error!);
  return phone.e164;
}

function readCustomer(body: any, old?: AppointmentRow) {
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

function readStaff(value: unknown, old?: AppointmentRow): string {
  if (old && (value === undefined || value === old.staff_id)) return old.staff_id;
  const found = typeof value === 'string' && getDatabase().prepare('SELECT id FROM users WHERE id = ? AND is_active = 1').get(value);
  return found ? (value as string) : fail('Choose an active staff member');
}

function readStart(value: unknown, old?: AppointmentRow): string {
  const { timezone } = storeContext();
  // Unchanged wall time keeps its instant, which matters in the hour that repeats when clocks go back.
  if (old && (value === undefined || value === localStart(old.starts_at, timezone))) return old.starts_at;
  const match = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value) : null;
  if (!match) return fail('starts_at must be store time in the form YYYY-MM-DDTHH:MM');
  const instant = instantForLocalTime(dateParam(match[1], ''), match[2], timezone);
  return instant ? instant.toISOString() : fail('This time is skipped when the clocks change');
}

/** A service already on the appointment keeps the name, duration and price it was booked with. */
function readServices(value: unknown, booked: BookedService[]): BookedService[] {
  if (!Array.isArray(value) || value.length === 0) return fail('At least one service is required');
  if (value.length > MAX_SERVICES) return fail('Too many services');
  const left = [...booked];
  return value.map((id) => {
    const kept = left.findIndex((service) => service.product_id === id);
    if (kept >= 0) return left.splice(kept, 1)[0];
    const product = typeof id === 'string'
      ? getDatabase().prepare("SELECT * FROM products WHERE id = ? AND kind = 'service' AND is_active = 1 AND deleted_at IS NULL").get(id) as any
      : undefined;
    if (!product) return fail('Service not found');
    return {
      product_id: product.id,
      name: product.name,
      duration_minutes: Math.max(0, Math.round(Number(product.service_duration_minutes) || 0)),
      price: Number(product.price) || 0,
    };
  });
}

function checkDuration(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_DURATION) {
    fail(`Duration must be a whole number of minutes from 1 to ${MAX_DURATION}`);
  }
  return value as number;
}

/** Call inside the transaction that writes the slot. Back-to-back appointments do not overlap. */
function requireFreeSlot(slot: { staff_id: string; starts_at: string; duration_minutes: number }, exceptId: string): void {
  const start = Date.parse(slot.starts_at);
  const nearby = getDatabase().prepare(`
    SELECT starts_at, duration_minutes FROM appointments
    WHERE staff_id = ? AND id != ? AND status NOT IN ('cancelled', 'no_show') AND starts_at > ? AND starts_at < ?
  `).all(
    slot.staff_id, exceptId,
    new Date(start - MAX_DURATION * MINUTE_MS).toISOString(), new Date(start + slot.duration_minutes * MINUTE_MS).toISOString(),
  ) as { starts_at: string; duration_minutes: number }[];
  if (nearby.some((other) => Date.parse(other.starts_at) + other.duration_minutes * MINUTE_MS > start)) {
    fail('This staff member already has an appointment at this time', 409);
  }
}

function saveServices(id: string, services: BookedService[]): void {
  const db = getDatabase();
  db.prepare('DELETE FROM appointment_services WHERE appointment_id = ?').run(id);
  const insert = db.prepare('INSERT INTO appointment_services (appointment_id, sort_order, product_id, name, duration_minutes, price) VALUES (?, ?, ?, ?, ?, ?)');
  services.forEach((service, index) => insert.run(id, index, service.product_id, service.name, service.duration_minutes, service.price));
}

/** Creates an appointment, or changes the fields that were sent of an existing one. */
export function saveAppointment(input: unknown, userId: string, id?: string) {
  const body: any = input && typeof input === 'object' ? input : {};
  const savedId = withTxn(() => {
    const old = id === undefined ? undefined : readRow(id);
    if (old?.order_id) fail('This appointment is already checked out', 409);
    if (old && FREES_THE_SLOT.includes(old.status)) fail('Book this appointment again before changing it', 409);

    const booked = old ? servicesOf(old.id) : [];
    const services = old && body.service_ids === undefined ? booked : readServices(body.service_ids, booked);
    const values = {
      id: old?.id ?? randomUUID(),
      ...readCustomer(body, old),
      staff_id: readStaff(body.staff_id, old),
      starts_at: readStart(body.starts_at, old),
      duration_minutes: checkDuration(
        body.duration_minutes ?? (old && body.service_ids === undefined
          ? old.duration_minutes
          : services.reduce((sum, service) => sum + service.duration_minutes, 0)),
      ),
      notes: body.notes === undefined ? old?.notes ?? null : text(body.notes, 'Notes', 2000),
      now: now(),
    };
    requireFreeSlot(values, values.id);
    const db = getDatabase();
    if (old) {
      db.prepare(`UPDATE appointments SET customer_id = @customer_id, customer_name = @customer_name, customer_phone = @customer_phone,
        staff_id = @staff_id, starts_at = @starts_at, duration_minutes = @duration_minutes, notes = @notes, updated_at = @now WHERE id = @id`).run(values);
    } else {
      db.prepare(`INSERT INTO appointments (id, customer_id, customer_name, customer_phone, staff_id, starts_at, duration_minutes, status, notes, created_by, created_at, updated_at)
        VALUES (@id, @customer_id, @customer_name, @customer_phone, @staff_id, @starts_at, @duration_minutes, 'booked', @notes, @userId, @now, @now)`).run({ ...values, userId });
    }
    saveServices(values.id, services);
    return values.id;
  });
  return getAppointment(savedId);
}

/** `ownStaffId` limits the change to that person's own appointments and to arrived and completed. */
export function setAppointmentStatus(id: string, value: unknown, ownStaffId?: string) {
  const status = value as AppointmentStatus;
  if (typeof value !== 'string' || !Object.hasOwn(NEXT_STATUS, value)) fail(`Invalid status. Use: ${Object.keys(NEXT_STATUS).join(', ')}`);
  withTxn(() => {
    const row = readRow(id);
    if (ownStaffId !== undefined) {
      if (row.staff_id !== ownStaffId) fail('Appointment not found', 404);
      if (!STYLIST_STATUSES.includes(status)) fail('Insufficient permissions', 403);
    }
    if (row.status === status) return;
    if (row.order_id) fail('This appointment is already checked out', 409);
    if (!NEXT_STATUS[row.status].includes(status)) fail(`An appointment cannot change from ${row.status} to ${status}`, 409);
    if (FREES_THE_SLOT.includes(row.status)) requireFreeSlot(row, row.id);
    getDatabase().prepare('UPDATE appointments SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id);
  });
  return getAppointment(id);
}

/** As on the POS, a phone number brings its customer or makes a new one; without a number there is none. */
function customerForTicket(row: AppointmentRow): string | null {
  const db = getDatabase();
  if (row.customer_id && db.prepare('SELECT id FROM customers WHERE id = ?').get(row.customer_id)) return row.customer_id;
  const phone = normalizeOptionalPhone(row.customer_phone, getSettingValue('country') || '');
  if (!phone.e164) return null;
  const known = db.prepare('SELECT id FROM customers WHERE phone = ?').get(phone.e164) as { id: string } | undefined;
  if (known) return known.id;
  const id = `cust-${randomUUID()}`;
  db.prepare('INSERT INTO customers (id, name, phone, country_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, row.customer_name, phone.e164, phone.countryCode, now(), now());
  return id;
}

/** Turns the appointment into a ticket at the booked prices, once. */
export function checkOutAppointment(id: string, userId: string) {
  const order = withTxn(() => {
    const row = readRow(id);
    if (row.order_id) fail('This appointment is already checked out', 409);
    if (FREES_THE_SLOT.includes(row.status)) fail('Book this appointment again before checking it out', 409);
    const db = getDatabase();
    const services = servicesOf(id);
    for (const service of services) {
      if (!db.prepare("SELECT id FROM products WHERE id = ? AND kind = 'service' AND deleted_at IS NULL").get(service.product_id)) {
        fail(`${service.name} is no longer a service. Choose another one first.`, 409);
      }
    }
    const customerId = customerForTicket(row);
    const created = createOrder({
      userId,
      customerId,
      stylistId: row.staff_id,
      items: services.map((service) => ({ product_id: service.product_id, quantity: 1, performed_by_user_id: row.staff_id })),
      agreedPrices: services.map((service) => service.price),
    });
    db.prepare("UPDATE appointments SET order_id = ?, customer_id = ?, status = 'completed', updated_at = ? WHERE id = ?")
      .run(created.id, customerId, now(), id);
    return created;
  });
  return { order, appointment: getAppointment(id) };
}
