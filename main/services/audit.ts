/** The activity log (docs/design/money.md 9). Rows are only ever added. */
import { randomUUID } from 'node:crypto';
import type { AuditAction, AuditEntry } from '../../shared/money-types';
import { getDatabase, now } from '../db';
import { diffForAudit, redactForAudit } from '../lib/audit-redaction';

export interface AuditInput {
  userId?: string | null;
  action: AuditAction;
  entity: string;
  entityId?: string | number | null;
  amount?: number | null;
  reason?: string | null;
  approvedBy?: string | null;
  before?: unknown;
  after?: unknown;
}

const json = (value: unknown) => (value === undefined || value === null ? null : JSON.stringify(redactForAudit(value)));

/** The row for an entry, with the person's name and role as they are now. */
export function auditRow(input: AuditInput): AuditEntry {
  const user = input.userId
    ? getDatabase().prepare('SELECT name, role FROM users WHERE id = ?').get(input.userId) as { name: string; role: string } | undefined
    : undefined;
  return {
    id: randomUUID(),
    at: now(),
    user_id: input.userId ?? null,
    user_name: user?.name ?? null,
    role: user?.role ?? null,
    action: input.action,
    entity: input.entity,
    entity_id: input.entityId === undefined || input.entityId === null ? null : String(input.entityId),
    amount: input.amount ?? null,
    reason: input.reason ?? null,
    approved_by: input.approvedBy ?? null,
    before: json(input.before),
    after: json(input.after),
  };
}

const COLUMNS = ['id', 'at', 'user_id', 'user_name', 'role', 'action', 'entity', 'entity_id', 'amount', 'reason', 'approved_by', 'before', 'after'] as const;

/** Adds the rows that are not there yet, as when a file brings its log along. */
export function insertAuditRows(rows: Partial<AuditEntry>[]): void {
  const insert = getDatabase().prepare(`INSERT OR IGNORE INTO audit_log (${COLUMNS.join()}) VALUES (${COLUMNS.map(() => '?').join()})`);
  for (const row of rows) insert.run(...COLUMNS.map((column) => row[column] ?? null));
}

/** Call inside the transaction of the change it records. */
export function audit(input: AuditInput): void {
  insertAuditRows([auditRow(input)]);
}

/** One entry with only what differs, or none when nothing does. `name` says whose record it was, should it be deleted. */
export function auditChange(input: AuditInput, before: Record<string, unknown>, after: Record<string, unknown>, name?: string): void {
  const diff = diffForAudit(before, after);
  if (!diff) return;
  const side = (end: 'from' | 'to') => ({ ...(name ? { name } : {}), ...Object.fromEntries(Object.entries(diff).map(([key, value]) => [key, value[end]])) });
  audit({ ...input, before: side('from'), after: side('to') });
}
