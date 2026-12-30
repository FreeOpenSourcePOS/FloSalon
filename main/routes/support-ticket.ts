import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { app } from 'electron';
import { SCHEMA_VERSION, getAllSettings, getDatabase } from '../db';
import { AUDIT_REDACTED, isSecretKey } from '../lib/audit-redaction';
import { sanitizeLogTail } from '../lib/log-sanitizer';
import { normalizeOptionalPhone } from '../lib/phone';
import { requirePermission, type AuthedRequest } from '../services/authorization';
import { isOfflineMode } from '../services/offline-mode';
import { supportTickets } from '../services/support-tickets';

const router = Router();

const CATEGORIES = new Set(['general', 'bug', 'feature', 'account', 'printer', 'tax']);
const SEVERITIES = new Set(['low', 'normal', 'high', 'urgent']);
const TICKET_ID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOG_TAIL_MAX_BYTES = 200_000;

function profile(req: Request) {
  const settings = getAllSettings();
  const user = getDatabase()
    .prepare('SELECT name, email, phone FROM users WHERE id = ?')
    .get((req as AuthedRequest).user!.userId) as { name: string; email: string | null; phone: string | null };
  return {
    contact_name: user.name || '',
    contact_email: user.email || settings.email || '',
    contact_phone: user.phone || settings.business_phone || '',
    business_name: settings.business_name || '',
    country: settings.country || '',
    app_version: app.getVersion(),
    platform: process.platform,
  };
}

function redact(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeLogTail(value);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, isSecretKey(key) ? AUDIT_REDACTED : redact(child)]),
  );
}

/** Facts about this install. No customer, sales or staff data, and no computer name. */
function systemDiagnostics(req: Request, category: string): Record<string, unknown> {
  const settings = getAllSettings();
  const printers = getDatabase()
    .prepare('SELECT connection_type, profile_id, paper_width, columns, cut_mode FROM printers')
    .all();
  return redact({
    category,
    app_version: app.getVersion(),
    electron: process.versions.electron ?? null,
    platform: process.platform,
    os_version: process.getSystemVersion?.() ?? null,
    arch: process.arch,
    schema_version: SCHEMA_VERSION,
    country: settings.country,
    currency: settings.currency,
    timezone: settings.timezone,
    language: settings.language,
    submitted_by_role: (req as AuthedRequest).user!.role,
    printers: Object.fromEntries(printers.slice(0, 20).map((printer, index) => [index + 1, printer])),
  }) as Record<string, unknown>;
}

function logTail(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  return Buffer.from(sanitizeLogTail(value), 'utf8').subarray(-LOG_TAIL_MAX_BYTES).toString('utf8');
}

router.use(requirePermission('support.use'));

router.get('/profile', (req: Request, res: Response) => {
  res.json(profile(req));
});

router.get('/', requirePermission('settings.manage'), (_req: Request, res: Response) => {
  const rows = getDatabase()
    .prepare('SELECT * FROM support_ticket_outbox ORDER BY datetime(created_at) DESC, rowid DESC LIMIT 100')
    .all() as Record<string, string | null>[];
  const tickets = rows.map((row) => {
    const payload = JSON.parse(row.payload!) as { subject: string; severity: string; event_code: string };
    return {
      client_ticket_id: row.client_ticket_id,
      subject: payload.subject,
      category: payload.event_code.replace(/^support\./, ''),
      severity: payload.severity,
      status: row.status,
      support_code: row.support_code,
      last_error: row.last_error,
      created_at: row.created_at,
      delivered_at: row.delivered_at,
    };
  });
  res.json({ tickets });
});

router.get('/:id/status', (req: Request, res: Response) => {
  if (!TICKET_ID_RE.test(req.params.id)) {
    res.status(400).json({ error: 'Invalid ticket id' });
    return;
  }
  const row = getDatabase()
    .prepare(`
      SELECT client_ticket_id, status, support_code, last_error
      FROM support_ticket_outbox WHERE client_ticket_id = ?
    `)
    .get(req.params.id.toLowerCase());
  if (row) res.json(row);
  else res.status(404).json({ error: 'Ticket not found' });
});

router.post('/retry', requirePermission('settings.manage'), (_req: Request, res: Response) => {
  if (isOfflineMode()) {
    res.status(409).json({ error: 'Turn Offline mode off to send tickets', code: 'offline_mode' });
    return;
  }
  res.status(202).json({ queued: supportTickets.retryAll() });
});

const submitLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many support requests. Please try again later.' },
});

router.post('/', submitLimit, (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const subject = text(body.subject, 255);
  const message = text(body.message, 20_000);
  if (!subject || !message) {
    res.status(400).json({ error: 'Subject and message are required' });
    return;
  }
  const suppliedId = body.client_ticket_id;
  if (suppliedId !== undefined && (typeof suppliedId !== 'string' || !TICKET_ID_RE.test(suppliedId))) {
    res.status(400).json({ error: 'client_ticket_id must be a UUID' });
    return;
  }

  // A field left out gets the profile's value; a field sent empty stays empty.
  const defaults = profile(req);
  const contact = (key: 'contact_name' | 'contact_email' | 'contact_phone') =>
    body[key] === undefined || body[key] === null ? defaults[key] : text(body[key], 255);
  const email = contact('contact_email');
  if (email && !EMAIL_RE.test(email)) {
    res.status(400).json({ error: 'contact_email must be a valid email address' });
    return;
  }
  const phone = normalizeOptionalPhone(contact('contact_phone'), defaults.country);
  if (!phone.valid && typeof body.contact_phone === 'string') {
    res.status(400).json({ error: 'contact_phone must be a valid phone number' });
    return;
  }

  const category = CATEGORIES.has(String(body.category)) ? String(body.category) : 'general';
  const withDiagnostics = body.include_diagnostics === true;
  const id = typeof suppliedId === 'string' ? suppliedId.toLowerCase() : randomUUID();
  supportTickets.submit({
    client_ticket_id: id,
    subject,
    message,
    category,
    severity: SEVERITIES.has(String(body.severity)) ? String(body.severity) : 'normal',
    contact: {
      name: contact('contact_name') || undefined,
      email: email || undefined,
      phone: phone.e164 ?? undefined,
    },
    diagnostics: withDiagnostics ? systemDiagnostics(req, category) : undefined,
    log_tail: withDiagnostics ? logTail(body.log_tail) : undefined,
  });
  res.status(202).json({ client_ticket_id: id, status: 'queued' });
});

export const supportTicketRoutes = router;
