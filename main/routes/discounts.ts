/** Discount limits (docs/design/money.md 5 and 12). */
import { Router, Request, Response } from 'express';
import { DEFAULT_DISCOUNT_LIMITS, type DiscountLimits } from '../../shared/money-types';
import { getDatabase, upsertSettings, withTxn } from '../db';
import { discountLimit } from '../services/approval';
import { audit } from '../services/audit';
import { hasPermission, requirePermission, type AuthedRequest } from '../services/authorization';

const router = Router();
const ROLES = Object.keys(DEFAULT_DISCOUNT_LIMITS) as (keyof DiscountLimits)[];

const limits = (): DiscountLimits => Object.fromEntries(ROLES.map((role) => [role, discountLimit(role)])) as DiscountLimits;
const userOf = (req: Request) => (req as AuthedRequest).user!.userId;
/** Percent; null means no limit. */
const limitOf = (userId: string) =>
  discountLimit((getDatabase().prepare('SELECT role FROM users WHERE id = ?').get(userId) as { role: string }).role);

// Everyone may read their own limit; all limits are for `settings.manage`.
router.get('/limits', (req: Request, res: Response) => {
  const userId = userOf(req);
  res.json({ limit: limitOf(userId), ...(hasPermission(userId, 'settings.manage') ? { limits: limits() } : {}) });
});

router.put('/limits', requirePermission('settings.manage'), (req: Request, res: Response) => {
  const userId = userOf(req);
  const sent = req.body?.limits ?? {};
  const given = ROLES.filter((role) => sent[role] !== undefined);
  if (!given.length || given.some((role) => typeof sent[role] !== 'number' || sent[role] < 0 || sent[role] > 100)) {
    return res.status(400).json({ error: 'Each limit must be a number from 0 to 100' });
  }
  const before = limits();
  const after: DiscountLimits = { ...before, ...Object.fromEntries(given.map((role) => [role, sent[role]])) };
  // Nobody but the owner gives themselves or others more than they have.
  const own = limitOf(userId);
  if (own !== null && ROLES.some((role) => after[role] !== before[role] && (role === 'manager' || after[role] > own))) {
    return res.status(403).json({ error: 'Only the owner can make this change' });
  }
  withTxn(() => {
    upsertSettings({ discount_limits: JSON.stringify(after) });
    audit({ userId, action: 'discount_limits.change', entity: 'settings', before, after });
  });
  res.json({ limit: limitOf(userId), limits: after });
});

export const discountRoutes = router;
