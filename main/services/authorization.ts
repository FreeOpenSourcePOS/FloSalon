import type { NextFunction, Request, Response } from 'express';
import { getDatabase } from '../db';
import { roleHasPermission, type PermissionId } from '../../shared/permissions';

export type AuthedRequest = Request & { user?: { userId: string; role: string } };

/** Reads the current role from the database; the role claim in a token is never trusted. */
export function hasPermission(userId: string, permission: PermissionId): boolean {
  const user = getDatabase()
    .prepare('SELECT role, is_active FROM users WHERE id = ?')
    .get(userId) as { role: string; is_active: number } | undefined;
  return user?.is_active === 1 && roleHasPermission(user.role, permission);
}

/** Admits a request whose user has at least one of the permissions. Must follow requireAuth. */
export function requireAnyPermission(...permissions: PermissionId[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const userId = (req as AuthedRequest).user?.userId;
    if (!userId) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!permissions.some((permission) => hasPermission(userId, permission))) {
      res.status(403).json({ error: 'Insufficient permissions' });
      return;
    }
    next();
  };
}

export const requirePermission = (permission: PermissionId) => requireAnyPermission(permission);

/** Leaves reads open to signed-in staff and gates every write. */
export function requirePermissionForWrites(permission: PermissionId) {
  const guard = requirePermission(permission);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === 'GET' || req.method === 'HEAD') next();
    else guard(req, res, next);
  };
}
