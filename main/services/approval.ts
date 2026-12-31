/**
 * What a signed-in person may do alone, and who can approve the rest with their staff PIN
 * (docs/design/money.md 4 and 5).
 */
import bcrypt from 'bcryptjs';
import { DEFAULT_DISCOUNT_LIMITS, type Approval, type Approver, type DiscountLimits } from '../../shared/money-types';
import { roleHasPermission, type PermissionId } from '../../shared/permissions';
import { getDatabase, getSettingValue, onDatabaseReplaced } from '../db';
import { audit, type AuditInput } from './audit';
import { OrderInputError } from './order-totals';

/** A discount of so much percent of the list value, or something only a permission allows. */
export type ApprovalNeed = { percent: number } | { permission: PermissionId };

const MAX_WRONG = 5;
const WINDOW_MS = 15 * 60_000;
/** Times of wrong PINs per approver. */
const wrong = new Map<string, number[]>();
onDatabaseReplaced(() => wrong.clear());

/** Percent; null means no limit. */
export function discountLimit(role: string): number | null {
  if (role === 'owner') return null;
  let saved: Partial<DiscountLimits> = {};
  try { saved = JSON.parse(getSettingValue('discount_limits') || '{}') ?? {}; } catch { /* the defaults apply */ }
  const key = role as keyof DiscountLimits;
  const limit = saved[key];
  return typeof limit === 'number' ? limit : DEFAULT_DISCOUNT_LIMITS[key] ?? 0;
}

function covers(role: string, need: ApprovalNeed): boolean {
  if ('permission' in need) return roleHasPermission(role, need.permission);
  const limit = discountLimit(role);
  return limit === null || need.percent <= limit + 1e-9;
}

/** A refusal is usually thrown inside a transaction, which would take its log entry along; so it is written after. */
function logAfter(entry: AuditInput): void {
  const write = () => audit(entry);
  if (getDatabase().inTransaction) queueMicrotask(write);
  else write();
}

/** The fifth wrong PIN within 15 minutes blocks that approver for 15 minutes. Forgotten at a restart. */
function checkPin(userId: string, approverId: string, hash: string, pin: unknown): void {
  const recent = (wrong.get(approverId) ?? []).filter((at) => Date.now() - at < WINDOW_MS);
  const blocked = () => new OrderInputError('Too many wrong PINs. Try again in 15 minutes.', 429, { code: 'pin_blocked' });
  if (recent.length >= MAX_WRONG) throw blocked();
  if (bcrypt.compareSync(String(pin ?? ''), hash)) return;
  const last = recent.length + 1 >= MAX_WRONG;
  // The block runs from the last wrong PIN, so the earlier ones are moved up to it.
  wrong.set(approverId, last ? Array(MAX_WRONG).fill(Date.now()) : [...recent, Date.now()]);
  logAfter({ userId, action: 'approval.wrong_pin', entity: 'user', entityId: approverId });
  if (last) throw blocked();
  throw new OrderInputError('Wrong PIN', 403, { code: 'wrong_pin' });
}

/**
 * Null when `userId` may do it alone, else who approved. Throws a 403 `approval_needed` naming those who could,
 * which `sendOrderError` answers with.
 */
export function approve(userId: string, need: ApprovalNeed, approval?: Approval): string | null {
  const users = getDatabase().prepare('SELECT id, name, role, pin FROM users WHERE is_active = 1 ORDER BY name')
    .all() as { id: string; name: string; role: string; pin: string | null }[];
  const role = users.find((user) => user.id === userId)?.role;
  if (role && covers(role, need)) return null;

  const able = users.filter((user) => (user.role === 'owner' || user.role === 'manager') && covers(user.role, need));
  const approver = approval && able.find((user) => user.id === approval.approver_id && user.pin);
  if (!role || !approver) {
    throw new OrderInputError('A manager or owner must approve this', 403, {
      code: 'approval_needed',
      ...('percent' in need ? { percent: need.percent, limit: discountLimit(role ?? '') } : {}),
      approvers: able.map((user): Approver => ({ id: user.id, name: user.name, role: user.role as Approver['role'], has_pin: !!user.pin })),
    });
  }
  checkPin(userId, approver.id, approver.pin!, approval.pin);
  return approver.id;
}
