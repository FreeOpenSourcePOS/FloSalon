/**
 * /api/staff — salon staff management.
 * Everyone signed in can list staff to assign services; only managers see contact details or make changes.
 */
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { addMissingStaff, getDatabase, getSettingValue, now, withTxn } from '../db';
import { normalizeOptionalPhone } from '../lib/phone';
import { hasPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { PEOPLE, syncStaffFromUser } from '../services/staff';
import { todayBounds } from '../services/store-context';
import { notBuilt } from './not-built';
import { ROLE_KEYS, isRole } from '../../shared/permissions';
import { PASSWORD_POLICY_MESSAGE, validatePassword } from '../../shared/password-policy';

const router = Router();
const manage = requirePermission('staff.manage');

const FIELDS = `id, name, email, phone, phone_country_code, role, category_ids,
  (pin IS NOT NULL AND pin != '') AS has_pin, is_active, created_at, updated_at`;

type StaffRow = { id: string; name: string; email: string | null; phone: string | null; role: string; is_active: number; category_ids: string | null; has_pin: number };

class StaffError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const actorId = (req: Request) => (req as AuthedRequest).user!.userId;
const read = (id: string) => getDatabase().prepare(`SELECT ${FIELDS} FROM ${PEOPLE} people WHERE id = ?`).get(id) as StaffRow | undefined;
const hasSignIn = (id: string) => !!getDatabase().prepare('SELECT 1 FROM users WHERE id = ?').get(id);

function present(row: StaffRow) {
  return { ...row, has_pin: row.has_pin === 1, category_ids: row.category_ids ? JSON.parse(row.category_ids) : [] };
}

function handle(work: (req: Request, res: Response) => unknown) {
  return (req: Request, res: Response): void => {
    try {
      work(req, res);
    } catch (error: any) {
      res.status(error instanceof StaffError ? error.status : 500).json({ error: error.message });
    }
  };
}

function checkRole(req: Request, ...roles: unknown[]): void {
  for (const role of roles) {
    if (!isRole(role)) throw new StaffError(400, `role must be one of: ${ROLE_KEYS.join(', ')}`);
    if (role === 'owner' && !hasPermission(actorId(req), 'staff.privileged.manage')) {
      throw new StaffError(403, 'Only an owner can manage owner accounts');
    }
  }
}

function uniqueEmail(value: unknown, exceptId = ''): string | null {
  const email = String(value ?? '').trim();
  if (!email) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new StaffError(400, 'Enter a valid email address');
  if (getDatabase().prepare('SELECT id FROM users WHERE lower(email) = lower(?) AND id != ?').get(email, exceptId)) {
    throw new StaffError(400, 'Email already in use');
  }
  return email;
}

function uniquePhone(value: unknown, exceptId = '') {
  const phone = normalizeOptionalPhone(value, getSettingValue('country') || '');
  if (!phone.valid) throw new StaffError(400, phone.error!);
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
  if (member.role !== 'owner' || member.is_active !== 1) return;
  const others = getDatabase()
    .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'owner' AND is_active = 1 AND id != ?")
    .get(member.id) as { count: number };
  if (others.count === 0) throw new StaffError(400, 'The salon needs at least one active owner');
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
  res.json({
    staff: rows.map((row) => (full ? present(row) : { id: row.id, name: row.name, role: row.role, is_active: row.is_active, category_ids: present(row).category_ids })),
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
  res.json({ staff: { ...present(member), performance } });
}));

router.post('/', manage, handle((req, res) => {
  const { name, role } = req.body;
  if (!String(name ?? '').trim()) throw new StaffError(400, 'Name is required');
  checkRole(req, role);
  const email = uniqueEmail(req.body.email);
  const phone = uniquePhone(req.body.phone);
  if (!email && !phone.e164) throw new StaffError(400, 'Enter an email address or a phone number to sign in with');
  const id = uuidv4();
  withTxn(() => {
    getDatabase()
      .prepare(`INSERT INTO users (id, name, email, phone, phone_country_code, password, role, pin, category_ids, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
      .run(id, String(name).trim(), email, phone.e164, phone.countryCode, hashPassword(req.body.password), role, hashPin(req.body.pin),
        Array.isArray(req.body.category_ids) ? JSON.stringify(req.body.category_ids.map(String)) : null, now(), now());
    addMissingStaff();
  });
  res.status(201).json({ staff: present(read(id)!) });
}));

/** A person without a sign-in: only what concerns the person can change, until a contact gives them one. */
function changePerson(member: StaffRow, body: any): void {
  if (body.password || body.pin || (body.role !== undefined && body.role !== member.role)) {
    throw new StaffError(400, 'Enter an email address or a phone number to sign in with');
  }
  const set: Record<string, unknown> = {};
  if (body.name !== undefined) {
    if (!String(body.name).trim()) throw new StaffError(400, 'Name is required');
    set.name = String(body.name).trim();
  }
  if (body.phone !== undefined) set.phone = null;
  if (body.is_active !== undefined) set.left_on = body.is_active ? null : now().slice(0, 10);
  if (Array.isArray(body.category_ids)) set.category_ids = JSON.stringify(body.category_ids.map(String));
  set.updated_at = now();
  const columns = Object.keys(set);
  getDatabase()
    .prepare(`UPDATE staff SET ${columns.map((column) => `${column} = ?`).join(', ')}, version = version + 1 WHERE id = ?`)
    .run(...columns.map((column) => set[column]), member.id);
}

/** As the sign-in such a person had before v8: a password nobody knows, until one is set. */
function addSignIn(id: string): void {
  getDatabase().prepare(`INSERT INTO users (id, name, password, role, category_ids, is_active, created_at, updated_at)
    SELECT id, name, ?, 'stylist', category_ids, left_on IS NULL, created_at, ? FROM staff WHERE id = ?`)
    .run(bcrypt.hashSync(randomBytes(32).toString('hex'), 10), now(), id);
}

function change(req: Request): { staff: ReturnType<typeof present> } {
  const body = req.body ?? {};
  const member = read(req.params.id);
  if (!member) throw new StaffError(404, 'Staff member not found');
  checkRole(req, member.role, body.role ?? member.role);
  if (!hasSignIn(member.id)) {
    if (!String(body.email ?? '').trim() && !String(body.phone ?? '').trim()) {
      changePerson(member, body);
      return { staff: present(read(member.id)!) };
    }
    addSignIn(member.id);
  }

  const set: Record<string, unknown> = {};
  if (body.name !== undefined) {
    if (!String(body.name).trim()) throw new StaffError(400, 'Name is required');
    set.name = String(body.name).trim();
  }
  if (body.email !== undefined) set.email = uniqueEmail(body.email, member.id);
  if (body.phone !== undefined) {
    const phone = uniquePhone(body.phone, member.id);
    set.phone = phone.e164;
    set.phone_country_code = phone.countryCode;
  }
  if (!('email' in set ? set.email : member.email) && !('phone' in set ? set.phone : member.phone)) {
    throw new StaffError(400, 'Enter an email address or a phone number to sign in with');
  }
  if (body.role !== undefined && body.role !== member.role) { keepAnOwner(member); set.role = body.role; }
  if (body.is_active !== undefined) {
    if (!body.is_active) keepAnOwner(member);
    set.is_active = body.is_active ? 1 : 0;
  }
  if (body.pin !== undefined) set.pin = hashPin(body.pin);
  if (Array.isArray(body.category_ids)) set.category_ids = JSON.stringify(body.category_ids.map(String));
  if (body.password) {
    set.password = hashPassword(body.password);
    set.tokens_valid_after = now();
  }
  set.updated_at = now();
  const columns = Object.keys(set);
  getDatabase()
    .prepare(`UPDATE users SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`)
    .run(...columns.map((column) => set[column]), member.id);
  syncStaffFromUser(member.id);
  return { staff: present(read(member.id)!) };
}

router.put('/:id', manage, handle((req, res) => res.json(withTxn(() => change(req)))));

router.delete('/:id', manage, handle((req, res) => {
  const member = read(req.params.id);
  if (!member) throw new StaffError(404, 'Staff member not found');
  checkRole(req, member.role);
  keepAnOwner(member);
  withTxn(() => {
    if (!hasSignIn(member.id)) {
      changePerson(member, { is_active: false });
      return;
    }
    getDatabase().prepare('UPDATE users SET is_active = 0, updated_at = ? WHERE id = ?').run(now(), member.id);
    syncStaffFromUser(member.id);
  });
  res.json({ message: 'Staff member deactivated' });
}));

// Sign-in apart from the person, leaving, and what each person offers (docs/design/scheduler.md 6.2).
router.put('/:id/signin', manage, notBuilt);
router.delete('/:id/signin', manage, notBuilt);
router.post('/:id/leave-salon', manage, notBuilt);
router.post('/:id/return', manage, notBuilt);
router.get('/:id/services', manage, notBuilt);
router.put('/:id/services', manage, notBuilt);

export const staffRoutes = router;
