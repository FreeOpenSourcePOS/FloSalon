import type { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import * as net from 'node:net';
import { getDatabase, parseDbTimestamp } from '../db';
import { getJWTSecret } from '../security/jwt-secret';

export type SessionUser = { userId: string; role: string; iat?: number };

const PUBLIC_ROUTES = new Set([
  'GET /api/health',
  'GET /api/info',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'GET /api/auth/setup/status',
  'POST /api/auth/setup/initialize',
  // These two answer only this computer (security/loopback).
  'POST /api/auth/setup/restore',
  'POST /api/auth/recover-password',
]);

export function signSession(userId: string, role: string): string {
  return jwt.sign({ userId, role }, getJWTSecret(), { expiresIn: '24h' });
}

/** Resolves a bearer token to an active user, with the role as it is now in the database. */
export function verifySession(authorization: string | undefined): SessionUser | null {
  if (!authorization?.startsWith('Bearer ')) return null;
  try {
    const decoded = jwt.verify(authorization.slice(7), getJWTSecret(), { algorithms: ['HS256'] }) as SessionUser;
    const user = getDatabase()
      .prepare('SELECT role, is_active, tokens_valid_after FROM users WHERE id = ?')
      .get(decoded.userId) as { role: string; is_active: number; tokens_valid_after: string | null } | undefined;
    if (!user || user.is_active !== 1) return null;
    // `iat` has whole seconds, so compare whole seconds.
    if (user.tokens_valid_after) {
      const validAfter = Math.floor(parseDbTimestamp(user.tokens_valid_after).getTime() / 1000);
      if ((decoded.iat ?? 0) < validAfter) return null;
    }
    return { userId: decoded.userId, role: user.role, iat: decoded.iat };
  } catch {
    return null;
  }
}

/** Every /api route needs a session unless it is listed in PUBLIC_ROUTES. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  // Express matches routes case-insensitively and ignores a trailing slash; so must this check.
  const path = req.path.toLowerCase().replace(/\/+$/, '');
  if (path !== '/api' && !path.startsWith('/api/')) return next();
  if (PUBLIC_ROUTES.has(`${req.method} ${path}`)) return next();
  const user = verifySession(req.headers.authorization);
  if (!user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  (req as Request & { user?: SessionUser }).user = user;
  next();
}

/** Counts only failed attempts, so a busy counter is never locked out by normal sign-ins. */
export function authRateLimit(limit = 10) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many attempts. Please try again later.' },
  });
}

function isLanAddress(ip: string): boolean {
  if (net.isIP(ip) === 6) return ip === '::1';
  if (net.isIP(ip) !== 4) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** Browsers may call the API from this machine, `.local` names and private addresses only. */
export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const host = new URL(origin).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost' || host.endsWith('.local') || isLanAddress(host);
  } catch {
    return false;
  }
}

export const corsOptions = {
  origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) =>
    callback(null, isAllowedOrigin(origin)),
};
