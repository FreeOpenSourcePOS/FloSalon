/**
 * Live updates (docs/design/scheduler.md 6.4): a WebSocket that says which kind of thing changed, never what.
 * Screens then refetch through the API, so nothing here needs more than a sign-in.
 */
import type { NextFunction, Request, Response } from 'express';
import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { LIVE_TOPICS, type LiveTopic } from '../../shared/live';
import { onDatabaseReplaced } from '../db';
import { verifySession } from '../middleware/auth';
import { isAllowedHost, isAllowedOrigin, isLoopbackAddress } from '../security/local-network';
import { isNetworkAccessOn, onNetworkAccessChange } from './network-access';

/** `waiting` are connections that have not signed in yet; they never count against the signed-in `clients`. */
export const LIVE_LIMITS = { authMs: 5000, pingMs: 30_000, recheckMs: 60_000, clients: 50, waiting: 20 };

type Client = { remote: boolean; token?: string };
const clients = new Map<WebSocket, Client>();
const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096 });

const signedIn = (token: string) => verifySession(`Bearer ${token}`) !== null;

/** No closing handshake: the other side cannot hold the connection open. */
function drop(socket: WebSocket): void {
  clients.delete(socket);
  socket.terminate();
}

const changed = (topics: readonly LiveTopic[], businessDate?: string) =>
  JSON.stringify({ type: 'changed', topics, business_date: businessDate });

/** Call after the transaction has committed. */
export function publish(topics: readonly LiveTopic[], businessDate?: string): void {
  const message = changed(topics, businessDate);
  for (const [socket, { token }] of clients) {
    if (!token) continue;
    if (signedIn(token)) socket.send(message);
    else drop(socket);
  }
}

function readToken(data: unknown): string | null {
  try {
    const message = JSON.parse(String(data));
    return message?.type === 'auth' && typeof message.token === 'string' ? message.token : null;
  } catch {
    return null;
  }
}

function accept(socket: WebSocket, remote: boolean): void {
  const waiting = [...clients].filter(([, other]) => !other.token);
  if (waiting.length >= LIVE_LIMITS.waiting) drop(waiting[0][0]);
  const client: Client = { remote };
  clients.set(socket, client);

  let alive = true;
  const authTimer = setTimeout(() => drop(socket), LIVE_LIMITS.authMs);
  const ping = setInterval(() => {
    if (!alive) return drop(socket);
    alive = false;
    socket.ping();
  }, LIVE_LIMITS.pingMs);
  const recheck = setInterval(() => { if (client.token && !signedIn(client.token)) drop(socket); }, LIVE_LIMITS.recheckMs);

  socket.on('pong', () => { alive = true; });
  // Such as a message over the size limit; `ws` closes the connection itself.
  socket.on('error', () => clients.delete(socket));
  socket.on('close', () => {
    clearTimeout(authTimer);
    clearInterval(ping);
    clearInterval(recheck);
    clients.delete(socket);
  });
  socket.once('message', (data) => {
    if (!clients.has(socket)) return;
    const token = readToken(data);
    const count = [...clients.values()].filter((other) => other.token).length;
    if (!token || !signedIn(token) || count >= LIVE_LIMITS.clients) return drop(socket);
    client.token = token;
    clearTimeout(authTimer);
    // Signing in is all a client ever says.
    socket.on('message', () => drop(socket));
    // Tells the client it is connected, and to fetch whatever it missed.
    socket.send(changed(LIVE_TOPICS));
  });
}

/** Serves `/api/live` on a listener, with the Host, Origin and network rules of the API. */
export function attachLive(server: Server): void {
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const { host, origin } = req.headers;
    const remote = !isLoopbackAddress(req.socket.remoteAddress);
    if (req.url?.split('?')[0] !== '/api/live' || !isAllowedHost(host) || !isAllowedOrigin(origin, host) || (remote && !isNetworkAccessOn())) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => accept(ws, remote));
  });
}

export function closeLive(remoteOnly = false): void {
  for (const [socket, client] of clients) if (!remoteOnly || client.remote) drop(socket);
}

onNetworkAccessChange((enabled) => { if (!enabled) closeLive(true); });
// A restored database may not know these sessions; reconnecting checks them and fetches everything again.
onDatabaseReplaced(() => closeLive());

/**
 * Which screens a successful write under a path makes out of date; the first match counts. A new route that
 * writes needs a line here, or nothing when its path is already covered. A refused or rolled-back request
 * answers 400 or more and publishes nothing. Writes made outside a request call `publish` themselves.
 */
const STALE: [RegExp, readonly LiveTopic[]][] = [
  [/^\/api\/appointments\/(series\/)?check$/, []],
  [/^\/api\/refunds(\/|$)/, ['visits', 'tickets', 'cash', 'stock']],
  [/^\/api\/(bills|pay)(\/|$)/, ['visits', 'tickets', 'cash']],
  [/^\/api\/cash(\/|$)/, ['cash']],
  // Shown on the calendar and beside it; no money or ticket changes.
  [/^\/api\/(reminders|waitlist)(\/|$)/, ['visits']],
  // Checking out and changing a ticket also sell, or put back.
  [/^\/api\/(appointments|orders|order-items)(\/|$)/, ['visits', 'tickets', 'stock']],
  [/^\/api\/(customers|clients)(\/|$)/, ['visits', 'tickets']],
  [/^\/api\/(stock|products)(\/|$)/, ['stock']],
  [/^\/api\/printers\/print-bill(\/|$)/, ['tickets']],
  [/^\/api\/schedule(\/|$)/, ['schedule', 'visits']],
  [/^\/api\/(staff|users|db\/import)(\/|$)/, LIVE_TOPICS],
];
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function publishWrites(req: Request, res: Response, next: NextFunction): void {
  // Express matches routes case-insensitively and ignores a trailing slash; so must this.
  const path = req.path.toLowerCase().replace(/\/+$/, '');
  const topics = WRITES.has(req.method) ? STALE.find(([pattern]) => pattern.test(path))?.[1] : undefined;
  if (topics?.length) res.on('finish', () => { if (res.statusCode < 400) publish(topics); });
  next();
}
