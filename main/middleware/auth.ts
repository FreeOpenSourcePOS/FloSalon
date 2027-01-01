import type { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { createHash, randomUUID } from 'node:crypto';
import { getDatabase, parseDbTimestamp } from '../db';
import { getJWTSecret } from '../security/jwt-secret';
import { isAllowedOrigin } from '../security/local-network';

export type SessionUser = { userId: string; role: string; iat?: number; sid?: string };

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

const SESSION_SECONDS = 86_400;

/** A renewed token keeps its `sid`, so logging out ends every token of that sign-in. */
export function signSession(userId: string, role: string, sid: string = randomUUID()): string {
  return jwt.sign({ userId, role, sid }, getJWTSecret(), { expiresIn: SESSION_SECONDS });
}

/** Tokens from before v5 have no `sid`, so they are known by their own hash. */
const sessionKey = (token: string, sid?: string) => sid ?? createHash('sha256').update(token).digest('hex');

/** Ends the session of a validly signed token; anything else is ignored. */
export function revokeSession(authorization: string | undefined): void {
  if (!authorization?.startsWith('Bearer ')) return;
  const token = authorization.slice(7);
  let sid: string | undefined;
  try {
    sid = (jwt.verify(token, getJWTSecret(), { algorithms: ['HS256'] }) as SessionUser).sid;
  } catch {
    return;
  }
  const db = getDatabase();
  const nowSeconds = Math.floor(Date.now() / 1000);
  db.prepare('DELETE FROM revoked_sessions WHERE expires_at < ?').run(nowSeconds);
  // No token of this session, renewed ones included, lives longer than this.
  db.prepare('INSERT OR REPLACE INTO revoked_sessions (session_key, expires_at) VALUES (?, ?)')
    .run(sessionKey(token, sid), nowSeconds + SESSION_SECONDS);
}

/** Resolves a bearer token to an active user, with the role as it is now in the database. */
export function verifySession(authorization: string | undefined): SessionUser | null {
  if (!authorization?.startsWith('Bearer ')) return null;
  try {
    const decoded = jwt.verify(authorization.slice(7), getJWTSecret(), { algorithms: ['HS256'] }) as SessionUser;
    const key = sessionKey(authorization.slice(7), decoded.sid);
    if (getDatabase().prepare('SELECT 1 FROM revoked_sessions WHERE session_key = ?').get(key)) return null;
    const user = getDatabase()
      .prepare('SELECT role, is_active, tokens_valid_after FROM users WHERE id = ?')
      .get(decoded.userId) as { role: string; is_active: number; tokens_valid_after: string | null } | undefined;
    if (!user || user.is_active !== 1) return null;
    // `iat` has whole seconds, so compare whole seconds.
    if (user.tokens_valid_after) {
      const validAfter = Math.floor(parseDbTimestamp(user.tokens_valid_after).getTime() / 1000);
      if ((decoded.iat ?? 0) < validAfter) return null;
    }
    return { userId: decoded.userId, role: user.role, iat: decoded.iat, sid: decoded.sid };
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

export function corsOptions(req: { headers: { origin?: string; host?: string } }, callback: (err: Error | null, options: { origin: boolean }) => void): void {
  callback(null, { origin: isAllowedOrigin(req.headers.origin, req.headers.host) });
}
