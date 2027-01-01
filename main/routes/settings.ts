import { Router, Request, Response } from 'express';
import QRCode from 'qrcode';
import { getAllSettings as readSettings, getDatabase, isInternalSettingKey, now, upsertSettings as writeSettings, withTxn } from '../db';
import { getCountryByCode, isValidTimeZone, resolveRegionalSnapshot, resolveTenantCurrency } from '../countries';
import { normalizeBusinessDayStartTime } from '../../shared/business-date';
import { DEFAULT_PREPAID_SETTINGS } from '../../shared/prepaid-types';
import type { AuditAction } from '../../shared/money-types';
import { audit, auditChange } from '../services/audit';
import { requirePermission, type AuthedRequest } from '../services/authorization';
import { loyaltySettings } from '../services/loyalty';
import { MESSAGE_SETTING_KEYS } from '../services/reminders';
import { OFFLINE_MODE_SETTING, isOfflineMode, notifyOfflineModeChanged } from '../services/offline-mode';
import { isNetworkAccessOn, setNetworkAccess } from '../services/network-access';
import { MDNS_HOST, lanAddresses } from '../security/local-network';

const router = Router();
const manage = requirePermission('settings.manage');
router.use('/tax', requirePermission('tax.manage'));
// Only the store's currency, locale and time zone are for everyone; the rest is for who manages it.
router.use((req, res, next) => {
  if (req.method === 'GET' && /^\/regional\/?$/i.test(req.path)) next();
  else manage(req, res, next);
});

// ── Helpers ────────────────────────────────────────────────────────────────

const getAllSettings = (_db?: unknown) => readSettings();
const upsertSettings = (_db: unknown, entries: Record<string, any>) =>
  writeSettings(Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, value === undefined ? undefined : String(value)])));

/** The settings the activity log follows. */
const LOGGED = {
  'settings.tax': ['tax_registered', 'tax_scheme', 'gstin', 'state_code', 'country'],
  'settings.loyalty': ['loyalty_enabled', 'loyalty_expiry_days', 'loyalty_points_per_rs', 'loyalty_redeem_value'],
} satisfies Partial<Record<AuditAction, string[]>>;
const userOf = (req: Request) => (req as AuthedRequest).user!.userId;

/** Runs `write` and records what it changed of them. */
function logged(req: Request, write: () => unknown): void {
  withTxn(() => {
    const before = readSettings();
    write();
    const after = readSettings();
    for (const [action, keys] of Object.entries(LOGGED) as [keyof typeof LOGGED, string[]][]) {
      // The salon's own tax number is no secret, unlike a client's, so it goes under a name that is not hidden.
      const values = (s: Record<string, string>) => Object.fromEntries(keys.map((key) => [key === 'gstin' ? 'tax_number' : key, s[key] ?? '']));
      auditChange({ userId: userOf(req), action, entity: 'settings' }, values(before), values(after));
    }
  });
}

function businessShape(s: Record<string, string>) {
  return {
    business_name:   s.business_name   || '',
    timezone:        s.timezone        || 'UTC',
    currency:        s.currency        || '',
    country:         s.country         || '',
    language:        s.language        || 'en',
    theme_accent:    s.theme_accent    || 'forest',
    theme_mode:      s.theme_mode      || 'light',
    business_day_start_time: normalizeBusinessDayStartTime(s.business_day_start_time),
    gstin:           s.gstin           || '',
    state_code:      s.state_code      || '',
    business_address: s.business_address || '',
    business_phone:  s.business_phone  || '',
    email:           s.email || '',
    bill_show_name:    s.bill_show_name    !== 'false',
    bill_show_address: s.bill_show_address !== 'false',
    bill_show_phone:   s.bill_show_phone   !== 'false',
    bill_show_gstn:    s.bill_show_gstn    === 'true',
  };
}

function taxShape(s: Record<string, string>) {
  return {
    tax_registered:       s.tax_registered === 'true',
    gstin:                s.gstin           || '',
    state_code:           s.state_code      || '',
    // Composition is an Indian scheme, so it is not offered or reported anywhere else.
    tax_scheme:           (s.country || 'IN') === 'IN' ? s.tax_scheme || 'regular' : 'regular',
    country:              s.country         || 'IN',
    ...loyaltySettings(),
  };
}

// ── Specific routes (must come BEFORE /:key wildcard) ─────────────────────

router.get('/business', (req: Request, res: Response) => {
  try {
    const s = getAllSettings(getDatabase());
    res.json(businessShape(s));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/business', (req: Request, res: Response) => {
  try {
    const { business_name, timezone, gstin, state_code, email,
      language, theme_accent, theme_mode, business_day_start_time,
      business_address, business_phone,
      bill_show_name, bill_show_address, bill_show_phone, bill_show_gstn } = req.body;

    if (timezone !== undefined && !isValidTimeZone(timezone)) return res.status(400).json({ error: 'Choose a valid time zone' });
    if (req.body.country !== undefined && !getCountryByCode(String(req.body.country))) return res.status(400).json({ error: 'Choose a supported country' });
    const db = getDatabase();
    const country = req.body.country === undefined ? undefined : getCountryByCode(String(req.body.country))!.code;
    const currency = req.body.currency === undefined
      ? undefined
      : resolveTenantCurrency(req.body.currency, country ?? getAllSettings(db).country);
    logged(req, () => upsertSettings(db, {
      business_name, timezone, currency, country, gstin, state_code, email,
      language, theme_accent, theme_mode, business_day_start_time,
      business_address, business_phone,
      bill_show_name, bill_show_address, bill_show_phone, bill_show_gstn,
    }));

    res.json(businessShape(getAllSettings(db)));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/tax', (req: Request, res: Response) => {
  try {
    const s = getAllSettings(getDatabase());
    res.json(taxShape(s));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/tax', (req: Request, res: Response) => {
  try {
    const { tax_registered, gstin, state_code, tax_scheme, country } = req.body;
    const db = getDatabase();
    if (tax_scheme !== undefined && !['regular', 'composition'].includes(tax_scheme)) {
      return res.status(400).json({ error: 'Choose the regular or the composition scheme' });
    }
    if (tax_scheme === 'composition' && (country ?? (getAllSettings(db).country || 'IN')) !== 'IN') {
      return res.status(400).json({ error: 'The composition scheme is only for stores in India' });
    }
    logged(req, () => upsertSettings(db, { tax_registered, gstin, state_code, tax_scheme, country }));
    res.json(taxShape(getAllSettings(db)));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/loyalty', (_req: Request, res: Response) => {
  res.json(loyaltySettings());
});

router.put('/loyalty', (req: Request, res: Response) => {
  try {
    const { loyalty_enabled, loyalty_expiry_days, loyalty_points_per_rs, loyalty_redeem_value } = req.body;
    const given = (value: unknown, ok: (number: number) => boolean) =>
      value === undefined || (value !== '' && value !== null && Number.isFinite(Number(value)) && ok(Number(value)));
    if (!given(loyalty_points_per_rs, (n) => n >= 0)) return res.status(400).json({ error: 'Points earned must be zero or more' });
    if (!given(loyalty_redeem_value, (n) => n > 0)) return res.status(400).json({ error: 'The value of a point must be more than zero' });
    if (!given(loyalty_expiry_days, (n) => Number.isInteger(n) && n >= 0 && n <= 36500)) {
      return res.status(400).json({ error: 'Enter whole days, or 0 for never' });
    }
    logged(req, () => upsertSettings(getDatabase(), { loyalty_enabled, loyalty_expiry_days, loyalty_points_per_rs, loyalty_redeem_value }));
    res.json(loyaltySettings());
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/regional', (_req: Request, res: Response) => {
  try {
    const s = getAllSettings();
    res.json(resolveRegionalSnapshot({ country: s.country, currency: s.currency, timezone: s.timezone }));
  } catch (error: any) {
    res.status(409).json({ error: error.message });
  }
});

router.get('/offline-mode', (_req: Request, res: Response) => {
  res.json({ enabled: isOfflineMode() });
});

router.put('/offline-mode', (req: Request, res: Response) => {
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be a boolean' });
  withTxn(() => writeSettings({ [OFFLINE_MODE_SETTING]: String(req.body.enabled) }));
  notifyOfflineModeChanged(req.body.enabled);
  res.json({ enabled: isOfflineMode() });
});

const networkOwner = requirePermission('network.manage');
/** What another device types; `localPort` is the port this request arrived on. */
const networkAccess = (req: Request) => ({
  enabled: isNetworkAccessOn(),
  addresses: [...lanAddresses(), MDNS_HOST].map((host) => `http://${host}:${req.socket.localPort}`),
});

/** With a QR code of the first network address for phones, which do not all find the `.local` name. */
async function withPhoneCode(access: ReturnType<typeof networkAccess>) {
  const [address, ...rest] = access.addresses;
  // The last address is always the name, so a lone one means there is no network.
  if (!access.enabled || !rest.length) return access;
  return { ...access, phone: { address, qr_data_url: await QRCode.toDataURL(address, { errorCorrectionLevel: 'M', width: 256 }) } };
}

router.get('/network-access', networkOwner, async (req: Request, res: Response) => {
  try {
    res.json(await withPhoneCode(networkAccess(req)));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/network-access', networkOwner, async (req: Request, res: Response) => {
  if (typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be a boolean' });
  // Read now: turning access off can close the connection this came on.
  const { addresses } = networkAccess(req);
  try {
    const before = isNetworkAccessOn();
    await setNetworkAccess(req.body.enabled);
    // Recorded once it has worked: the server rebinds while it is saved, which no transaction can wait for.
    if (before !== req.body.enabled) {
      audit({ userId: userOf(req), action: 'network.access', entity: 'settings', before: { enabled: before }, after: { enabled: req.body.enabled } });
    }
    res.json(await withPhoneCode({ enabled: isNetworkAccessOn(), addresses }));
  } catch (error: any) {
    console.error('[Server] Could not change network access:', error);
    res.status(500).json({ error: error.message });
  }
});

// ── Generic key-value routes ───────────────────────────────────────────────

router.get('/', (req: Request, res: Response) => {
  try {
    const s = getAllSettings(getDatabase());
    res.json({ settings: Object.fromEntries(Object.entries(s).filter(([key]) => !isInternalSettingKey(key))) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.use('/:key', (req: Request, res: Response, next: () => void) => {
  if (isInternalSettingKey(req.params.key)) return res.status(404).json({ error: 'Setting not found' });
  next();
});

router.get('/:key', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const setting = db.prepare('SELECT * FROM settings WHERE key = ?').get(req.params.key);
    if (!setting) {
      return res.status(404).json({ error: 'Setting not found' });
    }
    res.json({ setting });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/:key', (req: Request, res: Response) => {
  try {
    if (['country', 'currency', 'timezone', OFFLINE_MODE_SETTING].includes(req.params.key)) {
      return res.status(400).json({ error: 'Use the business or offline mode settings for this value' });
    }
    if (req.params.key === 'discount_limits') return res.status(400).json({ error: 'Use the discount settings for this value' });
    if (req.params.key === 'commission_base') return res.status(400).json({ error: 'Use the commission settings for this value' });
    if (Object.hasOwn(DEFAULT_PREPAID_SETTINGS, req.params.key)) return res.status(400).json({ error: 'Use the package and voucher settings for this value' });
    if (MESSAGE_SETTING_KEYS.includes(req.params.key)) return res.status(400).json({ error: 'Use the message settings for this value' });
    const { value } = req.body;
    if (value === undefined) {
      return res.status(400).json({ error: 'Value is required' });
    }
    const db = getDatabase();
    logged(req, () => db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(req.params.key, value, now()));

    const setting = db.prepare('SELECT * FROM settings WHERE key = ?').get(req.params.key);
    res.json({ setting });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export const settingsRoutes = router;
