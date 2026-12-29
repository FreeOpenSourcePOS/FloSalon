/**
 * Support tickets for the Flo team. A ticket is stored first and sent when the internet allows it.
 * This is the only part of FloSalon that talks to the Flo cloud, and it does so only while a ticket is
 * waiting: the first ticket registers the install, because the server accepts tickets only from a known store.
 */
import { app } from 'electron';
import {
  ensureCloudIdentity,
  getAllSettings,
  getDatabase,
  getSettingValue,
  now,
  onDatabaseReplaced,
  upsertSettings,
} from '../db';
import { sanitizeLogTail } from '../lib/log-sanitizer';
import { buildSignedHeaders, sha256Hex } from './cloud-signer';
import {
  getOfflineModeAbortSignal,
  isOfflineMode,
  onOfflineModeDisabled,
} from './offline-mode';

const DEFAULT_SERVER = 'https://blue.flopos.com';
const REQUEST_TIMEOUT_MS = 20_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 30 * 60_000;
const RETRY_AFTER_MAX_MS = 60 * 60_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type SupportTicketInput = {
  client_ticket_id: string;
  subject: string;
  message: string;
  category: string;
  severity: string;
  contact: { name?: string; email?: string; phone?: string };
  diagnostics?: Record<string, unknown>;
  log_tail?: string;
};

type OutboxRow = { client_ticket_id: string; payload: string; attempt_count: number };

/** `permanent`: trying the same request again cannot help. `scope`: whether other tickets would fail too. */
class SendError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
    readonly scope: 'ticket' | 'server',
    readonly retryAfterMs = 0,
  ) {
    super(message);
  }
}

function serverOrigin(): string {
  const override = process.env.FLOSALON_CLOUD_URL;
  if (override && (!app.isPackaged || process.env.NODE_ENV === 'test')) return new URL(override).origin;
  return DEFAULT_SERVER;
}

function retryAfterMs(response: Response): number {
  const seconds = Number(response.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, RETRY_AFTER_MAX_MS) : 0;
}

function httpError(response: Response, data: Record<string, unknown>, scope: 'ticket' | 'server'): SendError {
  const { status } = response;
  const detail = typeof data.error === 'string' ? `: ${data.error}` : '';
  const permanent = status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status);
  return new SendError(
    `The support server refused the request (${status})${detail}`,
    permanent,
    permanent ? scope : 'server',
    retryAfterMs(response),
  );
}

export class SupportTicketService {
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;
  private again = false;
  /** Set when the server itself failed, so the other waiting tickets do not each try it at once. */
  private holdUntil = 0;
  private abort = new AbortController();
  private unsubscribe: (() => void)[] = [];

  start(): void {
    if (this.running) return;
    this.running = true;
    this.abort = new AbortController();
    this.unsubscribe = [
      onOfflineModeDisabled(() => this.flushNow()),
      onDatabaseReplaced(() => this.flushNow()),
    ];
    void this.flush();
  }

  stop(): void {
    this.running = false;
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.abort.abort();
  }

  /** Stores the ticket. Submitting the same id again changes nothing. */
  submit(input: SupportTicketInput): void {
    const payload = {
      client_ticket_id: input.client_ticket_id,
      subject: input.subject,
      message: input.message,
      severity: input.severity,
      event_code: `support.${input.category}`,
      contact: input.contact,
      app_version: app.getVersion(),
      platform: process.platform,
      diagnostics: input.diagnostics,
      log_tail: input.log_tail,
    };
    const timestamp = now();
    getDatabase()
      .prepare(`
        INSERT OR IGNORE INTO support_ticket_outbox (client_ticket_id, payload, status, created_at, updated_at)
        VALUES (?, ?, 'pending', ?, ?)
      `)
      .run(input.client_ticket_id, JSON.stringify(payload), timestamp, timestamp);
    this.flushNow();
  }

  /** Puts every undelivered ticket back in the queue, including those the server refused. */
  retryAll(): number {
    const { changes } = getDatabase()
      .prepare(`
        UPDATE support_ticket_outbox SET status = 'pending', next_attempt_at = NULL, updated_at = ?
        WHERE status IN ('pending', 'failed')
      `)
      .run(now());
    this.flushNow();
    return changes;
  }

  flushNow(): void {
    this.holdUntil = 0;
    void this.flush();
  }

  /** Sends what is due. Concurrent calls share one run, and a call during a run causes one more. */
  flush(): Promise<void> {
    if (!this.running) return Promise.resolve();
    if (this.flushing) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      do {
        this.again = false;
        await this.sendDue();
      } while (this.again && this.running);
    })()
      .catch((error) => console.error('[Support] Sending tickets failed:', (error as Error).message))
      .finally(() => {
        this.flushing = null;
        this.schedule();
      });
    return this.flushing;
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.running || isOfflineMode()) return;
    try {
      const row = getDatabase()
        .prepare(`
          SELECT COUNT(*) AS n, MIN(COALESCE(next_attempt_at, '')) AS next
          FROM support_ticket_outbox WHERE status IN ('pending', 'sending')
        `)
        .get() as { n: number; next: string | null };
      if (!row.n) return;
      const due = Math.max(row.next ? Date.parse(row.next) : 0, this.holdUntil);
      // The floor keeps an unexpected failure from turning into a busy loop.
      const delay = Math.min(Math.max(due - Date.now(), 1000), RETRY_AFTER_MAX_MS);
      this.timer = setTimeout(() => void this.flush(), delay);
      this.timer.unref?.();
    } catch (error) {
      console.error('[Support] Could not schedule a retry:', (error as Error).message);
    }
  }

  private async sendDue(): Promise<void> {
    if (isOfflineMode() || this.holdUntil > Date.now()) return;
    const db = getDatabase();
    // Only one run is active at a time, so a row still in 'sending' was cut off. The server ignores
    // a client_ticket_id it already has, so sending it again is safe.
    db.prepare("UPDATE support_ticket_outbox SET status = 'pending' WHERE status = 'sending'").run();
    const rows = db
      .prepare(`
        SELECT client_ticket_id, payload, attempt_count FROM support_ticket_outbox
        WHERE status = 'pending' AND (next_attempt_at IS NULL OR datetime(next_attempt_at) <= datetime('now'))
        ORDER BY datetime(created_at), rowid
      `)
      .all() as OutboxRow[];
    for (const row of rows) {
      if (!this.running || isOfflineMode()) return;
      if (!(await this.sendOne(row))) return;
    }
  }

  /** Returns false when the remaining tickets should wait. */
  private async sendOne(row: OutboxRow): Promise<boolean> {
    const update = (status: string, fields: { code?: string; error?: string; nextAt?: string; attempts?: number }) =>
      getDatabase()
        .prepare(`
          UPDATE support_ticket_outbox SET status = @status, support_code = @code, last_error = @error,
            next_attempt_at = @nextAt, attempt_count = @attempts, updated_at = @at,
            delivered_at = CASE WHEN @status = 'delivered' THEN @at END
          WHERE client_ticket_id = @id
        `)
        .run({
          id: row.client_ticket_id,
          status,
          code: fields.code ?? null,
          error: fields.error ?? null,
          nextAt: fields.nextAt ?? null,
          attempts: fields.attempts ?? row.attempt_count,
          at: now(),
        });

    update('sending', {});
    try {
      const apiKey = await this.ensureRegistered();
      const code = await this.deliver(apiKey, row.payload);
      if (!this.running) return false;
      update('delivered', { code, attempts: row.attempt_count + 1 });
      return true;
    } catch (error) {
      if (!this.running) return false;
      if (isOfflineMode()) {
        update('pending', {});
        return false;
      }
      const failure =
        error instanceof SendError ? error : new SendError('The support server could not be reached', false, 'server');
      const attempts = row.attempt_count + 1;
      const message = sanitizeLogTail(failure.message).slice(0, 300);
      if (failure.permanent) {
        update('failed', { error: message, attempts });
      } else {
        const backoff = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(attempts - 1, 10));
        const nextAt = Date.now() + Math.max(backoff, failure.retryAfterMs);
        this.holdUntil = nextAt;
        update('pending', { error: message, attempts, nextAt: new Date(nextAt).toISOString() });
      }
      return failure.permanent && failure.scope === 'ticket';
    }
  }

  private async post(path: string, body: string, headers: Record<string, string>) {
    const response = await fetch(serverOrigin() + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
      redirect: 'error',
      signal: AbortSignal.any([
        this.abort.signal,
        getOfflineModeAbortSignal(),
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ]),
    });
    const text = await response.text();
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>;
    } catch {
      /* not JSON, for example the sign-in page of a public network */
    }
    return { response, data };
  }

  private async deliver(apiKey: string, payload: string): Promise<string> {
    const path = '/api/pos/support-ticket';
    const { posHash } = ensureCloudIdentity();
    const { response, data } = await this.post(
      path,
      payload,
      buildSignedHeaders(apiKey, posHash, 'POST', path, payload),
    );
    if (response.status === 401 && /api_key/i.test(String(data.error)) && this.running) {
      // The key was replaced on the server; the next attempt registers again and gets the current one.
      upsertSettings({ cloud_api_key: '' });
    }
    if (!response.ok) throw httpError(response, data, 'ticket');
    if (typeof data.support_code !== 'string' || !data.support_code) {
      throw new SendError('The support server sent an unexpected reply', false, 'server');
    }
    return data.support_code;
  }

  private async ensureRegistered(): Promise<string> {
    const origin = serverOrigin();
    const settings = getAllSettings();
    if (settings.cloud_api_key && settings.cloud_server_url === origin) return settings.cloud_api_key;

    const { posHash, deviceSecret } = ensureCloudIdentity();
    const owner = getDatabase()
      .prepare("SELECT name FROM users WHERE role = 'owner' AND is_active = 1 ORDER BY created_at LIMIT 1")
      .get() as { name: string } | undefined;
    const body = {
      pos_hash: posHash,
      device_secret_hash: sha256Hex(deviceSecret),
      platform: process.platform,
      arch: process.arch,
      app_version: app.getVersion(),
      run_mode: app.isPackaged ? 'release' : 'dev',
      store_type: 'salon',
      business: {
        name: settings.business_name || '',
        contact_name: owner?.name || '',
        // The server refuses the whole registration over a malformed address.
        email: EMAIL_RE.test(settings.email || '') ? settings.email : '',
        phone: settings.business_phone || '',
        country: settings.country || '',
        country_source: 'user',
        currency: settings.currency || '',
        timezone: settings.timezone || '',
        language: settings.language || '',
      },
      requested_at: now(),
    };
    const { response, data } = await this.post('/api/pos/register', JSON.stringify(body), {
      'X-Flo-POS-Hash': posHash,
    });
    if (!response.ok) throw httpError(response, data, 'server');
    if (typeof data.api_key !== 'string' || !data.api_key) {
      throw new SendError('The support server sent an unexpected reply', false, 'server');
    }
    // A restore may have swapped the database, and with it the identity this key belongs to.
    if (!this.running || getSettingValue('cloud_pos_hash') !== posHash) {
      throw new SendError('The registration was interrupted', false, 'server');
    }
    upsertSettings({
      cloud_server_url: origin,
      cloud_api_key: data.api_key,
      cloud_store_id: String(data.store_id ?? ''),
    });
    return data.api_key;
  }
}

export const supportTickets = new SupportTicketService();
