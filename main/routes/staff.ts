/**
 * /api/staff — salon staff management.
 * Everyone signed in can list staff to assign services; only managers see contact details or make changes.
 * The person (name, phone, services) and their sign-in (`/:id/signin`) are changed separately.
 */
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { getDatabase, getSettingValue, now, withTxn } from '../db';
import { normalizeOptionalPhone } from '../lib/phone';
import { audit, auditChange } from '../services/audit';
import { hasPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { applyMoves, PEOPLE, planMoves, upcomingLines } from '../services/staff';
import { storeContext, todayBounds } from '../services/store-context';
import type { AuditAction } from '../../shared/money-types';
import { ROLE_KEYS, isRole } from '../../shared/permissions';
import { PASSWORD_POLICY_MESSAGE, validatePassword } from '../../shared/password-policy';

const router = Router();
const manage = requirePermission('staff.manage');

const FIELDS = `id, name, email, phone, phone_country_code, role, category_ids,
  (pin IS NOT NULL AND pin != '') AS has_pin, is_active, created_at, updated_at,
  job_title, colour, does_services, left_on, version, sign_in, signin_phone`;

interface StaffRow {
  id: string; name: string; email: string | null; phone: string | null; phone_country_code: string | null; role: string;
  is_active: number; category_ids: string | null; has_pin: number; job_title: string | null; colour: string | null;
  does_services: number; left_on: string | null; version: number; sign_in: number; signin_phone: string | null;
}

class StaffError extends Error {
  constructor(readonly status: number, message: string, readonly details: object = {}) { super(message); }
}

const actorId = (req: Request) => (req as AuthedRequest).user!.userId;
const read = (id: string) => getDatabase().prepare(`SELECT ${FIELDS} FROM ${PEOPLE} people WHERE id = ?`).get(id) as StaffRow | undefined;
const hasUser = (id: string) => !!getDatabase().prepare('SELECT 1 FROM users WHERE id = ?').get(id);

/** Per-person service overrides, of one person or of everyone. */
function overrides(id?: string) {
  const rows = getDatabase()
    .prepare(`SELECT staff_id, product_id AS service_id, offered, price, duration_minutes FROM staff_services ${id ? 'WHERE staff_id = ?' : ''}`)
    .all(...(id ? [id] : [])) as { staff_id: string; service_id: string; offered: number; price: number | null; duration_minutes: number | null }[];
  return (staffId: string) => rows.filter((row) => row.staff_id === staffId)
    .map(({ staff_id: _staff, offered, ...row }) => ({ ...row, offered: offered === 1 }));
}

function present(row: StaffRow, services = overrides(row.id)) {
  return {
    ...row,
    has_pin: row.has_pin === 1,
    does_services: row.does_services === 1,
    sign_in: row.sign_in === 1,
    category_ids: row.category_ids ? JSON.parse(row.category_ids) as string[] : [],
    services: services(row.id),
  };
}

/** What the activity log records of a person. Contact details and the PIN are only marked as changed. */
function logged(id: string): Record<string, unknown> {
  const person = present(read(id)!);
  const service = getDatabase().prepare('SELECT name FROM products WHERE id = ?');
  return {
    name: person.name, phone: person.phone, job_title: person.job_title, colour: person.colour, does_services: person.does_services,
    category_ids: person.category_ids,
    services: person.services.map(({ service_id, ...terms }) => ({ service: (service.get(service_id) as { name: string } | undefined)?.name, ...terms })),
    role: person.sign_in ? person.role : null, sign_in: person.sign_in, email: person.email, signin_phone: person.signin_phone,
    pin_set: person.has_pin,
  };
}

const entry = (req: Request, id: string, action: AuditAction) => ({ userId: actorId(req), action, entity: 'user', entityId: id });

function logChange(req: Request, id: string, before: Record<string, unknown>): void {
  auditChange(entry(req, id, 'staff.changed'), before, logged(id), String(before.name));
}

/** A new sign-in or a change to one. A typed PIN or password is only marked as new. */
function logSignIn(req: Request, id: string, before: Record<string, unknown>): void {
  const after = logged(id);
  const typed = { ...(req.body.pin ? { pin: true } : {}), ...(req.body.password ? { password: true } : {}) };
  auditChange(entry(req, id, before.sign_in ? 'signin.changed' : 'signin.given'), before, { ...after, ...typed }, String(after.name));
}

const answer = (res: Response, id: string, status = 200) => res.status(status).json({ staff: present(read(id)!) });

function handle(work: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response): void => {
    try {
      work(req, res);
    } catch (error: any) {
      res.status(error instanceof StaffError ? error.status : 500).json({ error: error.message, ...error.details });
    }
  };
}

/** The person a request names, whom the caller may change. */
function target(req: Request): StaffRow {
  const member = read(req.params.id);
  if (!member) throw new StaffError(404, 'Staff member not found');
  checkRole(req, member.role);
  return member;
}

/** An edit must have been made on the version still saved. */
function requireFresh(req: Request, member: StaffRow): void {
  if (req.body?.version !== member.version) {
    throw new StaffError(409, 'Changed by someone else', { code: 'stale', current: present(member) });
  }
}

function checkRole(req: Request, ...roles: unknown[]): void {
  for (const role of roles) {
    if (!isRole(role)) throw new StaffError(400, `role must be one of: ${ROLE_KEYS.join(', ')}`);
    if (role === 'owner' && !hasPermission(actorId(req), 'staff.privileged.manage')) {
      throw new StaffError(403, 'Only an owner can manage owner accounts');
    }
  }
}

function uniqueEmail(value: unknown, exceptId: string): string | null {
  const email = String(value ?? '').trim();
  if (!email) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new StaffError(400, 'Enter a valid email address');
  if (getDatabase().prepare('SELECT id FROM users WHERE lower(email) = lower(?) AND id != ?').get(email, exceptId)) {
    throw new StaffError(400, 'Email already in use');
  }
  return email;
}

function readPhone(value: unknown) {
  const phone = normalizeOptionalPhone(value, getSettingValue('country') || '');
  if (!phone.valid) throw new StaffError(400, phone.error!);
  return phone;
}

/** A phone number used to sign in belongs to one person; the number on a person may repeat. */
function uniquePhone(value: unknown, exceptId: string) {
  const phone = readPhone(value);
  if (phone.e164 && getDatabase().prepare('SELECT id FROM users WHERE phone = ? AND id != ?').get(phone.e164, exceptId)) {
    throw new StaffError(400, 'Phone number already in use');
  }
  return phone;
}

function hashPin(value: unknown): string | null {
  const pin = String(value ?? '').trim();
  if (!pin) return null;
  if (!/^\d{4,8}$/.test(pin)) throw new StaffError(400, 'PIN must be 4 to 8 digits');
  return bcrypt.hashSync(pin, 10);
}

function hashPassword(value: unknown): string {
  if (typeof value !== 'string' || !validatePassword(value)) throw new StaffError(400, PASSWORD_POLICY_MESSAGE);
  return bcrypt.hashSync(value, 10);
}

/** The salon must always have an owner who can sign in. */
function keepAnOwner(member: StaffRow): void {
  if (member.role !== 'owner' || member.sign_in !== 1) return;
  const others = getDatabase()
    .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'owner' AND is_active = 1 AND id != ?")
    .get(member.id) as { count: number };
  if (others.count === 0) throw new StaffError(400, 'The salon needs at least one active owner');
}

function update(table: 'staff' | 'users', id: string, set: Record<string, unknown>): void {
  const columns = Object.keys(set);
  getDatabase()
    .prepare(`UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`)
    .run(...columns.map((column) => set[column]), id);
}

const touch = (id: string) => getDatabase().prepare('UPDATE staff SET version = version + 1, updated_at = ? WHERE id = ?').run(now(), id);

/** Sessions end at once, and stay ended if sign-in is given again. */
function removeSignIn(id: string): void {
  getDatabase().prepare('UPDATE users SET is_active = 0, tokens_valid_after = ?, updated_at = ? WHERE id = ?').run(now(), now(), id);
}

function writeServices(id: string, value: unknown): void {
  if (!Array.isArray(value)) throw new StaffError(400, 'services must be a list');
  const db = getDatabase();
  db.prepare('DELETE FROM staff_services WHERE staff_id = ?').run(id);
  const insert = db.prepare('INSERT OR REPLACE INTO staff_services (staff_id, product_id, offered, price, duration_minutes) VALUES (?, ?, ?, ?, ?)');
  for (const row of value) {
    const serviceId = String(row?.service_id ?? '');
    if (!db.prepare("SELECT 1 FROM products WHERE id = ? AND kind = 'service' AND deleted_at IS NULL").get(serviceId)) {
      throw new StaffError(400, 'Service not found');
    }
    const price = row.price ?? null;
    if (price !== null && (typeof price !== 'number' || !Number.isFinite(price) || price < 0)) {
      throw new StaffError(400, 'Price must be zero or more');
    }
    const minutes = row.duration_minutes ?? null;
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) {
      throw new StaffError(400, 'Duration must be a whole number of minutes from 1 to 1440');
    }
    insert.run(id, serviceId, row.offered === false ? 0 : 1, price, minutes);
  }
}

/** Writes the fields of the person that were sent. */
function writePerson(id: string, body: any): void {
  const set: Record<string, unknown> = {};
  if (body.name !== undefined) {
    set.name = String(body.name).trim();
    if (!set.name) throw new StaffError(400, 'Name is required');
  }
  if (body.phone !== undefined) set.phone = readPhone(body.phone).e164;
  if (body.job_title !== undefined) set.job_title = String(body.job_title ?? '').trim().slice(0, 100) || null;
  if (body.colour !== undefined) {
    if (body.colour && !/^#[0-9a-f]{6}$/i.test(body.colour)) throw new StaffError(400, 'Choose a colour');
    set.colour = body.colour || null;
  }
  if (body.does_services !== undefined) set.does_services = body.does_services ? 1 : 0;
  if (Array.isArray(body.category_ids)) set.category_ids = JSON.stringify(body.category_ids.map(String));
  if (Object.keys(set).length) update('staff', id, set);
  if (body.services !== undefined) writeServices(id, body.services);
  // The sign-in carries the name, and the categories that limit what the signed-in person sees.
  const copy = Object.fromEntries(Object.entries(set).filter(([column]) => column === 'name' || column === 'category_ids'));
  if (Object.keys(copy).length && hasUser(id)) update('users', id, { ...copy, updated_at: now() });
}

/** Gives a sign-in, gives it back, or changes it. */
function writeSignIn(req: Request, member: StaffRow, body: any): void {
  if (member.left_on) throw new StaffError(409, 'This person has left');
  const exists = hasUser(member.id);
  const role = body.role ?? (exists ? member.role : undefined);
  checkRole(req, role);
  const email = body.email === undefined ? member.email : uniqueEmail(body.email, member.id);
  const phone = body.phone === undefined
    ? { e164: member.signin_phone, countryCode: member.phone_country_code }
    : uniquePhone(body.phone, member.id);
  if (!email && !phone.e164) throw new StaffError(400, 'Enter an email address or a phone number to sign in with');
  if (role !== 'owner') keepAnOwner(member);

  const set: Record<string, unknown> = { email, phone: phone.e164, phone_country_code: phone.countryCode, role, is_active: 1, updated_at: now() };
  if (body.pin !== undefined) set.pin = hashPin(body.pin);
  // Giving sign-in, also again, needs a new password.
  if (body.password || member.sign_in !== 1) {
    set.password = hashPassword(body.password);
    set.tokens_valid_after = now();
  }
  if (!exists) {
    getDatabase().prepare(`INSERT INTO users (id, name, password, role, category_ids, created_at)
      SELECT id, name, ?, ?, category_ids, ? FROM staff WHERE id = ?`).run(set.password, role, now(), member.id);
  }
  update('users', member.id, set);
}

router.get('/', handle((req, res) => {
  let query = `SELECT ${FIELDS} FROM ${PEOPLE} people WHERE 1=1`;
  const params: any[] = [];
  if (req.query.role) { query += ' AND role = ?'; params.push(req.query.role); }
  if (req.query.active === 'true') query += ' AND is_active = 1';
  if (req.query.active === 'false') query += ' AND is_active = 0';
  const full = hasPermission(actorId(req), 'staff.manage');
  if (req.query.search) {
    // Matching on contact details would reveal them a few characters at a time.
    const columns = full ? ['name', 'email', 'phone'] : ['name'];
    query += ` AND (${columns.map((column) => `${column} LIKE ?`).join(' OR ')})`;
    params.push(...columns.map(() => `%${req.query.search}%`));
  }
  const rows = getDatabase().prepare(`${query} ORDER BY role, name`).all(...params) as StaffRow[];
  const services = overrides();
  res.json({
    staff: rows.map((row) => {
      const person = present(row, services);
      if (full) return person;
      const { id, name, role, is_active, category_ids, job_title, colour, does_services } = person;
      return { id, name, role, is_active, category_ids, job_title, colour, does_services, services: person.services };
    }),
  });
}));

router.get('/:id', manage, handle((req, res) => {
  const member = read(req.params.id);
  if (!member) throw new StaffError(404, 'Staff member not found');
  const performance = getDatabase()
    .prepare(`SELECT COUNT(*) AS services_performed, COALESCE(SUM(total), 0) AS total_sales
      FROM orders WHERE stylist_id = ? AND status != 'cancelled'
        AND datetime(created_at) >= ? AND datetime(created_at) < ?`)
    .get(req.params.id, ...todayBounds());
  res.json({ staff: { ...present(member), performance, upcoming: upcomingLines(member.id) } });
}));

router.post('/', manage, handle((req, res) => {
  const body = req.body ?? {};
  if (!String(body.name ?? '').trim()) throw new StaffError(400, 'Name is required');
  if (body.role !== undefined) checkRole(req, body.role);
  const id = uuidv4();
  withTxn(() => {
    getDatabase().prepare('INSERT INTO staff (id, name, does_services, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, String(body.name).trim(), body.role === undefined || ['stylist', 'assistant'].includes(body.role) ? 1 : 0, now(), now());
    writePerson(id, body);
    // A sign-in can come with the new person; `signin_phone` when it differs from their number.
    if (body.password || body.email || body.pin || body.signin_phone) {
      writeSignIn(req, read(id)!, { ...body, phone: body.signin_phone ?? body.phone });
    }
    const { name, role, sign_in } = logged(id);
    audit({ ...entry(req, id, 'staff.added'), after: { name, role, sign_in } });
  });
  answer(res, id, 201);
}));

router.put('/:id', manage, handle((req, res) => {
  withTxn(() => {
    const member = target(req);
    requireFresh(req, member);
    const before = logged(member.id);
    writePerson(member.id, req.body);
    touch(member.id);
    logChange(req, member.id, before);
  });
  answer(res, req.params.id);
}));

/** Only for someone nothing refers to; anyone else is marked as left. */
router.delete('/:id', manage, handle((req, res) => {
  withTxn(() => {
    const member = target(req);
    keepAnOwner(member);
    const db = getDatabase();
    const used = db.prepare(`SELECT 1 WHERE EXISTS (SELECT 1 FROM appointment_services WHERE staff_id = @id)
      OR EXISTS (SELECT 1 FROM order_items WHERE performed_by_user_id = @id)
      OR EXISTS (SELECT 1 FROM orders WHERE stylist_id = @id OR user_id = @id)
      OR EXISTS (SELECT 1 FROM appointments WHERE created_by = @id)
      OR EXISTS (SELECT 1 FROM visit_events WHERE user_id = @id)
      OR EXISTS (SELECT 1 FROM time_blocks WHERE created_by = @id)
      OR EXISTS (SELECT 1 FROM order_item_staff WHERE staff_id = @id)
      OR EXISTS (SELECT 1 FROM commission_entries WHERE staff_id = @id)
      OR EXISTS (SELECT 1 FROM tip_entries WHERE staff_id = @id)
      OR EXISTS (SELECT 1 FROM colour_formulas WHERE staff_id = @id)
      OR EXISTS (SELECT 1 FROM waitlist WHERE staff_id = @id OR created_by = @id)
      OR EXISTS (SELECT 1 FROM client_messages WHERE created_by = @id)
      OR EXISTS (SELECT 1 FROM stock_moves WHERE created_by = @id)
      OR EXISTS (SELECT 1 FROM stock_purchases WHERE created_by = @id OR undone_by = @id)
      OR EXISTS (SELECT 1 FROM stock_counts WHERE created_by = @id OR finished_by = @id)
      OR EXISTS (SELECT 1 FROM stock_count_lines WHERE counted_by = @id)`).get({ id: member.id });
    if (used) throw new StaffError(409, 'This person has history. Mark them as left instead.', { code: 'history' });
    audit({ ...entry(req, member.id, 'staff.deleted'), before: { name: member.name, role: member.role } });
    for (const table of ['staff_services', 'shift_patterns', 'shift_changes', 'time_blocks']) {
      db.prepare(`DELETE FROM ${table} WHERE staff_id = ?`).run(member.id);
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(member.id);
    db.prepare('DELETE FROM staff WHERE id = ?').run(member.id);
  });
  res.json({ message: 'Staff member deleted' });
}));

router.put('/:id/signin', manage, handle((req, res) => {
  withTxn(() => {
    const member = target(req);
    requireFresh(req, member);
    const before = logged(member.id);
    writeSignIn(req, member, req.body);
    touch(member.id);
    logSignIn(req, member.id, before);
  });
  answer(res, req.params.id);
}));

router.delete('/:id/signin', manage, handle((req, res) => {
  withTxn(() => {
    const member = target(req);
    keepAnOwner(member);
    removeSignIn(member.id);
    touch(member.id);
    if (member.sign_in) audit({ ...entry(req, member.id, 'signin.removed'), before: { name: member.name, role: member.role } });
  });
  answer(res, req.params.id);
}));

/**
 * `move_to` says who takes their bookings, or null for nobody; it is required when there are any. A booking that
 * would clash stops everything, unless `unassign_clashes` leaves those without a person.
 */
router.post('/:id/leave-salon', manage, handle((req, res) => {
  const unassigned = withTxn(() => {
    const member = target(req);
    requireFresh(req, member);
    if (member.left_on) return [];
    keepAnOwner(member);
    const lines = upcomingLines(member.id);
    const moveTo = req.body.move_to;
    if (lines.length && moveTo === undefined) {
      throw new StaffError(409, 'Choose what happens to their appointments', { code: 'choose', upcoming: lines });
    }
    const db = getDatabase();
    if (moveTo && (moveTo === member.id
      || !db.prepare('SELECT 1 FROM staff WHERE id = ? AND left_on IS NULL AND does_services = 1').get(moveTo))) {
      throw new StaffError(400, 'Choose an active staff member');
    }
    const moves = planMoves(lines, moveTo || null);
    const clashing = moves.filter((move) => move.clashes.length).map((move) => ({ ...move.line, types: move.clashes }));
    if (clashing.length && req.body.unassign_clashes !== true) {
      throw new StaffError(409, 'Some appointments would clash', { code: 'clash', clashes: clashing });
    }
    applyMoves(moves, member.id, actorId(req));
    const { today } = storeContext();
    db.prepare('UPDATE staff SET left_on = ? WHERE id = ?').run(today, member.id);
    db.prepare('DELETE FROM shift_patterns WHERE staff_id = ?').run(member.id);
    db.prepare('DELETE FROM shift_changes WHERE staff_id = ? AND date >= ?').run(member.id, today);
    removeSignIn(member.id);
    touch(member.id);
    audit({ ...entry(req, member.id, 'staff.left'), after: { name: member.name, moved_to: moveTo ? read(moveTo)?.name : undefined } });
    return clashing;
  });
  res.json({ staff: present(read(req.params.id)!), unassigned });
}));

/** Sign-in stays off until given again. */
router.post('/:id/return', manage, handle((req, res) => {
  withTxn(() => {
    const member = target(req);
    requireFresh(req, member);
    getDatabase().prepare('UPDATE staff SET left_on = NULL WHERE id = ?').run(member.id);
    touch(member.id);
    if (member.left_on) audit({ ...entry(req, member.id, 'staff.returned'), after: { name: member.name } });
  });
  answer(res, req.params.id);
}));

router.get('/:id/services', manage, handle((req, res) => {
  if (!read(req.params.id)) throw new StaffError(404, 'Staff member not found');
  res.json({ services: overrides(req.params.id)(req.params.id) });
}));

router.put('/:id/services', manage, handle((req, res) => {
  withTxn(() => {
    const member = target(req);
    requireFresh(req, member);
    const before = logged(member.id);
    writeServices(member.id, req.body.services);
    touch(member.id);
    logChange(req, member.id, before);
  });
  answer(res, req.params.id);
}));

export const staffRoutes = router;
