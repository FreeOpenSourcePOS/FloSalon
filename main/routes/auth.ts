import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { getAllSettings, getDatabase, getSettingValue, now, upsertSettings, withTxn } from '../db';
import { authRateLimit, revokeSession, signSession, type SessionUser } from '../middleware/auth';
import { isLoopbackAddress } from '../security/local-network';
import { getCountryByCode, isValidTimeZone, resolveRegionalSnapshot, resolveTenantCurrency } from '../countries';
import { normalizeOptionalPhone } from '../lib/phone';
import { PERMISSIONS, roleHasPermission, type PermissionId } from '../../shared/permissions';
import { PASSWORD_POLICY_MESSAGE, validatePassword } from '../../shared/password-policy';

const router = Router();

type UserRow = {
  id: string; name: string; email: string | null; phone: string | null; phone_country_code: string | null;
  password: string; role: string; category_ids: string | null;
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

function publicUser(user: Omit<UserRow, 'password'>) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    category_ids: user.category_ids ? JSON.parse(user.category_ids) : [],
    permissions: (Object.keys(PERMISSIONS) as PermissionId[]).filter((id) => roleHasPermission(user.role, id)),
  };
}

function session(user: Omit<UserRow, 'password'>) {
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
    if (!user || !bcrypt.compareSync(password, user.password)) return res.status(401).json({ error: 'Invalid credentials' });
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
    getDatabase()
      .prepare('UPDATE users SET password = ?, tokens_valid_after = ?, updated_at = ? WHERE id = ?')
      .run(bcrypt.hashSync(password, 10), now(), now(), user.id);
    // Older sessions end here; this one carries on with a new token.
    res.json({ message: 'Password changed successfully', access_token: signSession(user.id, user.role) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

const needsSetup = () => (getDatabase().prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count === 0;

router.get('/setup/status', (_req: Request, res: Response) => {
  res.json({ needsSetup: needsSetup() });
});

/** Creates the owner account and regional settings. Works once, while there are no users. */
router.post('/setup/initialize', authRateLimit(), (req: Request, res: Response) => {
  try {
    // The socket's own address: forwarded headers are whatever the caller typed.
    if (!isLoopbackAddress(req.socket.remoteAddress)) return res.status(403).json({ error: 'Set up FloSalon on the computer it runs on' });
    if (!needsSetup()) return res.status(409).json({ error: 'This salon is already set up' });
    const { name, email, password, business_name, language } = req.body;
    if (!name || !email || !password) return res.status(400).json({ error: 'Name, email, and password are required' });
    if (!validatePassword(password)) return res.status(400).json({ error: PASSWORD_POLICY_MESSAGE });

    const country = getCountryByCode(String(req.body.country || ''));
    if (!country) return res.status(400).json({ error: 'Choose a supported country' });
    const timezone = req.body.timezone || country.timezone;
    if (!isValidTimeZone(timezone)) return res.status(400).json({ error: 'Choose a valid time zone' });
    const phone = normalizeOptionalPhone(req.body.phone, country.code);
    if (!phone.valid) return res.status(400).json({ error: phone.error });

    const id = uuidv4();
    withTxn(() => {
      getDatabase()
        .prepare(`INSERT INTO users (id, name, email, phone, phone_country_code, password, role, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'owner', 1, ?, ?)`)
        .run(id, String(name).trim(), String(email).trim(), phone.e164, phone.countryCode, bcrypt.hashSync(password, 10), now(), now());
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
    });
    res.json(session(readUser(id)!));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export const authRoutes = router;
