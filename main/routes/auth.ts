import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import * as fs from 'fs';
import * as path from 'path';
import { finished } from 'stream';
import { v4 as uuidv4 } from 'uuid';
import { addMissingStaff, getAllSettings, getDatabase, getSettingValue, now, restoreBackup, upsertSettings, withTxn } from '../db';
import { authRateLimit, revokeSession, signSession, type SessionUser } from '../middleware/auth';
import { getCountryByCode, isValidTimeZone, resolveRegionalSnapshot, resolveTenantCurrency } from '../countries';
import { normalizeOptionalPhone } from '../lib/phone';
import { PERMISSIONS, roleHasPermission, type PermissionId } from '../../shared/permissions';
import { PASSWORD_POLICY_MESSAGE, validatePassword } from '../../shared/password-policy';
import { RECOVERY_PIN_MESSAGE, STARTING_DATA, TERMS_VERSION, validateRecoveryPin, type StartingData } from '../../shared/signup';
import { createTempFolder, removeTempFolder } from '../lib/temp-folder';
import { isFromThisComputer } from '../security/loopback';
import { audit } from '../services/audit';
import { checkBackupFile, NOT_A_BACKUP } from '../services/backup-file';
import { PEOPLE } from '../services/staff';
import { seedStartingData } from '../services/starting-data';

const router = Router();

type UserRow = {
  id: string; name: string; email: string | null; phone: string | null; phone_country_code: string | null;
  password: string; role: string; category_ids: string | null; recovery_pin_hash: string | null;
};

function buildLocalTenant(role: string) {
  const s = getAllSettings();
  let regional: ReturnType<typeof resolveRegionalSnapshot> | null = null;
  try {
    regional = resolveRegionalSnapshot({ country: s.country, currency: s.currency, timezone: s.timezone });
  } catch { /* country not configured yet */ }
  return {
    id: 1,
    business_name: s.business_name || 'My Salon',
    slug: 'local',
    business_type: 'salon',
    country: s.country || '',
    currency: regional?.currency || s.currency || '',
    currency_symbol: regional?.currencySymbol || s.currency_symbol || '',
    locale: regional?.locale || 'en',
    timezone: regional?.timezone || s.timezone || 'UTC',
    language: s.language || 'en',
    theme_accent: s.theme_accent || 'forest',
    theme_mode: s.theme_mode || 'light',
    plan: 'desktop',
    status: 'active',
    role,
  };
}

type PublicUserRow = Omit<UserRow, 'password' | 'recovery_pin_hash'>;

function publicUser(user: PublicUserRow) {
  const person = getDatabase().prepare(`SELECT does_services FROM ${PEOPLE} people WHERE id = ?`).get(user.id) as { does_services: number } | undefined;
  return {
    does_services: !!person?.does_services,
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    category_ids: user.category_ids ? JSON.parse(user.category_ids) : [],
    permissions: (Object.keys(PERMISSIONS) as PermissionId[]).filter((id) => roleHasPermission(user.role, id)),
  };
}

function session(user: PublicUserRow) {
  return {
    access_token: signSession(user.id, user.role),
    token_type: 'bearer',
    expires_in: 86400,
    user: publicUser(user),
    tenants: [buildLocalTenant(user.role)],
  };
}

const currentUser = (req: Request) => (req as Request & { user: SessionUser }).user;
const readUser = (id: string) => getDatabase().prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;

/** Only requests the rate limit let through get here, so the log cannot be flooded. What was typed is not kept. */
const signInFailed = (user: UserRow | undefined) => audit({ action: 'signin.failed', entity: 'user', entityId: user?.id });

/** Finds an active user by email address or phone number. */
function findByIdentifier(identifier: string): UserRow | undefined {
  const db = getDatabase();
  if (identifier.includes('@')) {
    return db.prepare('SELECT * FROM users WHERE lower(email) = lower(?) AND is_active = 1').get(identifier) as UserRow | undefined;
  }
  const phone = normalizeOptionalPhone(identifier, getSettingValue('country') || '');
  if (!phone.valid || !phone.e164) return undefined;
  return db.prepare('SELECT * FROM users WHERE phone = ? AND is_active = 1').get(phone.e164) as UserRow | undefined;
}

router.post('/login', authRateLimit(), (req: Request, res: Response) => {
  try {
    const identifier = String(req.body.identifier ?? req.body.email ?? '').trim();
    const password = String(req.body.password ?? '');
    if (!identifier || !password) return res.status(400).json({ error: 'Email or phone, and password are required' });
    const user = findByIdentifier(identifier);
    if (!user || !bcrypt.compareSync(password, user.password)) {
      signInFailed(user);
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    res.json(session(user));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/tenants/select', (req: Request, res: Response) => {
  const { userId, role, sid } = currentUser(req);
  res.json({ access_token: signSession(userId, role, sid), token_type: 'bearer', tenant: buildLocalTenant(role) });
});

router.post('/logout', (req: Request, res: Response) => {
  revokeSession(req.headers.authorization);
  res.json({ message: 'Logged out successfully' });
});

router.post('/refresh', (req: Request, res: Response) => {
  const { userId, role, sid } = currentUser(req);
  res.json({ access_token: signSession(userId, role, sid), token_type: 'bearer', expires_in: 86400 });
});

router.get('/me', (req: Request, res: Response) => {
  const user = readUser(currentUser(req).userId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ user: publicUser(user), tenants: [buildLocalTenant(user.role)] });
});

router.post('/password/change', authRateLimit(), (req: Request, res: Response) => {
  try {
    const { current_password, password } = req.body;
    const user = readUser(currentUser(req).userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!bcrypt.compareSync(String(current_password ?? ''), user.password)) return res.status(400).json({ error: 'Current password is incorrect' });
    if (!validatePassword(password)) return res.status(400).json({ error: PASSWORD_POLICY_MESSAGE });
    withTxn(() => {
      getDatabase()
        .prepare('UPDATE users SET password = ?, tokens_valid_after = ?, updated_at = ? WHERE id = ?')
        .run(bcrypt.hashSync(password, 10), now(), now(), user.id);
      audit({ userId: user.id, action: 'password.changed', entity: 'user', entityId: user.id });
    });
    // Older sessions end here; this one carries on with a new token.
    res.json({ message: 'Password changed successfully', access_token: signSession(user.id, user.role) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

const THIS_COMPUTER_ONLY = 'This only works on the computer that runs FloSalon';
const RECOVERY_MAX_FAILURES = 5;
const RECOVERY_LOCK_MS = 15 * 60 * 1000;
/** Checked when there is no PIN to check, so an unknown account takes as long to refuse as a wrong PIN. */
const NO_PIN_HASH = bcrypt.hashSync('no recovery pin', 10);

/**
 * Wrong recovery attempts, counted for the whole salon and kept in the database. One count for every name
 * typed in means a lock says nothing about which accounts exist, and a restart does not clear it.
 */
function recoveryAttempts(): { failures: number; lockedUntil: number } {
  const saved = getSettingValue('recovery_attempts');
  const attempts = saved ? JSON.parse(saved) : { failures: 0, lockedUntil: 0 };
  return attempts.lockedUntil && attempts.lockedUntil <= Date.now() ? { failures: 0, lockedUntil: 0 } : attempts;
}

const saveRecoveryAttempts = (failures: number) => upsertSettings({
  recovery_attempts: JSON.stringify({ failures, lockedUntil: failures >= RECOVERY_MAX_FAILURES ? Date.now() + RECOVERY_LOCK_MS : 0 }),
});

/** "Forgot password?": an owner proves who they are with the recovery PIN. No session, no internet. */
router.post('/recover-password', (req: Request, res: Response) => {
  try {
    if (!isFromThisComputer(req)) return res.status(403).json({ error: THIS_COMPUTER_ONLY });
    const identifier = String(req.body.identifier ?? '').trim();
    const pin = String(req.body.pin ?? '');
    const { password } = req.body;
    if (!identifier || !pin) return res.status(400).json({ error: 'Email or phone, and recovery PIN are required' });
    if (!validatePassword(password)) return res.status(400).json({ error: PASSWORD_POLICY_MESSAGE });
    const { failures, lockedUntil } = recoveryAttempts();
    if (lockedUntil) return res.status(429).json({ error: 'Too many attempts. Please try again later.' });

    const user = findByIdentifier(identifier);
    const hash = user?.role === 'owner' ? user.recovery_pin_hash : null;
    if (!bcrypt.compareSync(pin, hash || NO_PIN_HASH) || !hash) {
      withTxn(() => {
        saveRecoveryAttempts(failures + 1);
        signInFailed(user);
      });
      return res.status(400).json({ error: 'Wrong account or recovery PIN' });
    }
    withTxn(() => {
      getDatabase()
        .prepare('UPDATE users SET password = ?, tokens_valid_after = ?, updated_at = ? WHERE id = ?')
        .run(bcrypt.hashSync(password, 10), now(), now(), user!.id);
      saveRecoveryAttempts(0);
      audit({ userId: user!.id, action: 'password.recovered', entity: 'user', entityId: user!.id });
    });
    res.json({ message: 'Password changed successfully' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/recovery-pin', (req: Request, res: Response) => {
  res.json({ set: Boolean(readUser(currentUser(req).userId)?.recovery_pin_hash) });
});

router.put('/recovery-pin', authRateLimit(), (req: Request, res: Response) => {
  try {
    const user = readUser(currentUser(req).userId);
    if (!user || user.role !== 'owner') return res.status(403).json({ error: 'Only an owner can set a recovery PIN' });
    if (!bcrypt.compareSync(String(req.body.current_password ?? ''), user.password)) return res.status(400).json({ error: 'Current password is incorrect' });
    if (!validateRecoveryPin(req.body.pin)) return res.status(400).json({ error: RECOVERY_PIN_MESSAGE });
    withTxn(() => {
      getDatabase()
        .prepare('UPDATE users SET recovery_pin_hash = ?, updated_at = ? WHERE id = ?')
        .run(bcrypt.hashSync(req.body.pin, 10), now(), user.id);
      saveRecoveryAttempts(0);
      audit({ userId: user.id, action: 'recovery_pin.set', entity: 'user', entityId: user.id });
    });
    res.json({ set: true });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

const needsSetup = () => (getDatabase().prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count === 0;

router.get('/setup/status', (_req: Request, res: Response) => {
  res.json({ needsSetup: needsSetup() });
});

const MAX_BACKUP_BYTES = 512 * 1024 * 1024;

/** Saves the request body to `file`. False when it is larger than a backup may be; the rest is read and dropped. */
function receiveFile(req: Request, file: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const handle = fs.openSync(file, 'w', 0o600);
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BACKUP_BYTES) fs.writeFileSync(handle, chunk);
    });
    finished(req, (error) => {
      fs.closeSync(handle);
      if (error) reject(error);
      else resolve(size <= MAX_BACKUP_BYTES);
    });
  });
}

/**
 * Restores a backup before anyone has signed up. There is no account to check, so it answers only this
 * computer and only while the database has no users. The body is the backup file itself.
 */
router.post('/setup/restore', async (req: Request, res: Response) => {
  // A refused upload is still read to its end, so that the client gets the answer.
  const refuse = (status: number, error: string) => { req.resume(); res.status(status).json({ error }); };
  if (!isFromThisComputer(req)) return refuse(403, THIS_COMPUTER_ONLY);
  if (!needsSetup()) return refuse(409, 'This salon is already set up');
  // A web page from elsewhere cannot send this type without the browser asking first, which CORS refuses.
  if (!req.is('application/octet-stream')) return refuse(400, NOT_A_BACKUP);
  if (Number(req.headers['content-length']) > MAX_BACKUP_BYTES) return refuse(413, 'The backup file is too large');

  let folder: string | undefined;
  try {
    folder = createTempFolder('restore');
    const file = path.join(folder, 'backup.db');
    if (!(await receiveFile(req, file))) return refuse(413, 'The backup file is too large');
    const problem = checkBackupFile(file);
    if (problem) return refuse(400, problem);
    // Someone may have signed up while the file was arriving.
    if (!needsSetup()) return refuse(409, 'This salon is already set up');
    const result = restoreBackup(file);
    if (!result.success) return refuse(422, 'The backup could not be restored');
    res.json({ message: 'Backup restored' });
  } catch (error: any) {
    console.error('[Auth] Restore failed:', error);
    refuse(500, 'The backup could not be restored');
  } finally {
    if (folder) await removeTempFolder(folder);
  }
});

/** Creates the owner account and regional settings. Works once, while there are no users. */
router.post('/setup/initialize', authRateLimit(), (req: Request, res: Response) => {
  try {
    // The socket's own address: forwarded headers are whatever the caller typed.
    if (!isFromThisComputer(req)) return res.status(403).json({ error: 'Set up FloSalon on the computer it runs on' });
    if (!needsSetup()) return res.status(409).json({ error: 'This salon is already set up' });
    const { name, email, password, business_name, language } = req.body;
    if (!name || !email || !password) return res.status(400).json({ error: 'Name, email, and password are required' });
    if (!validatePassword(password)) return res.status(400).json({ error: PASSWORD_POLICY_MESSAGE });
    if (req.body.terms_accepted !== true) return res.status(400).json({ error: 'Accept the terms to continue' });
    if (!validateRecoveryPin(req.body.recovery_pin)) return res.status(400).json({ error: RECOVERY_PIN_MESSAGE });
    const startingData = (req.body.starting_data ?? 'starter') as StartingData;
    if (!STARTING_DATA.includes(startingData)) return res.status(400).json({ error: 'Choose what to start with' });

    const country = getCountryByCode(String(req.body.country || ''));
    if (!country) return res.status(400).json({ error: 'Choose a supported country' });
    const timezone = req.body.timezone || country.timezone;
    if (!isValidTimeZone(timezone)) return res.status(400).json({ error: 'Choose a valid time zone' });
    const phone = normalizeOptionalPhone(req.body.phone, country.code);
    if (!phone.valid) return res.status(400).json({ error: phone.error });

    const id = uuidv4();
    withTxn(() => {
      getDatabase()
        .prepare(`INSERT INTO users (id, name, email, phone, phone_country_code, password, role, is_active,
            recovery_pin_hash, terms_accepted_at, terms_version, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'owner', 1, ?, ?, ?, ?, ?)`)
        .run(id, String(name).trim(), String(email).trim(), phone.e164, phone.countryCode, bcrypt.hashSync(password, 10),
          bcrypt.hashSync(req.body.recovery_pin, 10), now(), TERMS_VERSION, now(), now());
      upsertSettings({
        business_type: 'salon',
        business_name: business_name ? String(business_name).trim() : undefined,
        business_phone: phone.e164 || undefined,
        country: country.code,
        currency: resolveTenantCurrency(req.body.currency, country.code),
        currency_symbol: '',
        timezone,
        language: language ? String(language) : 'en',
      });
      addMissingStaff();
      seedStartingData(startingData, id);
    });
    res.json(session(readUser(id)!));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export const authRoutes = router;
