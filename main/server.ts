import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import * as http from 'http';
import * as net from 'net';
import * as path from 'path';
import * as fs from 'fs';
import { registerRoutes } from './routes';
import { corsOptions, requireAuth } from './middleware/auth';
import { getSettingValue } from './db';
import { contentSecurityPolicy } from './security/csp';
import { isAllowedHost, isLoopbackAddress, lanAddresses } from './security/local-network';
import { isNetworkAccessOn, onNetworkAccessChange } from './services/network-access';
import { attachLive, closeLive } from './services/live';

const PORT_ATTEMPTS = 10;
// `localhost` can resolve to either loopback address, so both are served.
const LOOPBACK_V6 = '::1';
const ipv4Host = (open: boolean) => (open ? '0.0.0.0' : '127.0.0.1');

type Listeners = { v4: http.Server; v6: http.Server | null };

let listeners: Listeners | null = null;
let activePort = 0;
/** Whether the IPv4 listener accepts other devices. */
let open = false;
let unsubscribe: (() => void) | null = null;
let rebinding: Promise<void> = Promise.resolve();

/** The port in use, which differs from PORT when another app (FloCafe, for one) already holds it. */
export function getServerPort(): number {
  return activePort;
}

export function isServerRunning(): boolean {
  return listeners !== null;
}

function getFrontendDir(): string | null {
  const candidates = [
    path.join(__dirname, '../../frontend/out'),
    path.join(process.resourcesPath || '', 'frontend-out'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

export function createApp(frontendDir: string | null = getFrontendDir()): Express {
  const app = express();
  const policy = contentSecurityPolicy(frontendDir);

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!isAllowedHost(req.headers.host)) {
      res.status(403).json({ error: 'This address is not one of this computer\'s' });
      return;
    }
    // A connection kept open from before access was turned off gets no further.
    if (!isLoopbackAddress(req.socket.remoteAddress) && !isNetworkAccessOn()) {
      res.status(403).json({ error: 'Other devices are not allowed' });
      return;
    }
    res.setHeader('Content-Security-Policy', policy(req.headers.host!));
    next();
  });
  app.use(cors(corsOptions));
  app.use(express.json({ limit: '10mb' }));
  app.use(requireAuth);

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'FloSalon Local API',
      version: require('../../package.json').version,
      timestamp: new Date().toISOString(),
    });
  });

  // What the sign-in screen needs before anyone has signed in.
  app.get('/api/info', (_req: Request, res: Response) => {
    res.json({
      app: 'flosalon',
      version: require('../../package.json').version,
      business_name: getSettingValue('business_name') || '',
      country: getSettingValue('country') || '',
      language: getSettingValue('language') || 'en',
      theme_accent: getSettingValue('theme_accent') || 'forest',
      theme_mode: getSettingValue('theme_mode') || 'light',
    });
  });

  registerRoutes(app);
  app.use('/api', (_req: Request, res: Response) => { res.status(404).json({ error: 'Not found' }); });

  if (frontendDir) {
    console.log(`[Server] Serving frontend from: ${frontendDir}`);
    app.use(express.static(frontendDir));
    app.get(/^(?!\/api).*$/, (_req: Request, res: Response) => {
      // The static export writes one index.html per route: /pos -> /pos/index.html.
      const route = _req.path.replace(/^\/+|\/+$/g, '');
      const page = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(route) ? path.join(frontendDir, route, 'index.html') : '';
      res.sendFile(page && fs.existsSync(page) ? page : path.join(frontendDir, 'index.html'));
    });
  } else {
    console.warn('[Server] Frontend build not found. Run `npm run build:frontend` first.');
    app.get('/', (_req: Request, res: Response) => {
      res.send(`
        <html><body style="font-family:sans-serif;padding:2rem">
          <h2>FloSalon – Frontend not built</h2>
          <p>Run <code>npm run build:frontend</code> then restart the app.</p>
        </body></html>
      `);
    });
  }

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[Server] Error:', err);
    const status = Number((err as { status?: number }).status) || 500;
    res.status(status).json({ error: status < 500 ? err.message : 'Internal server error' });
  });

  return app;
}

function listen(app: Express, host: string, port: number): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    attachLive(server);
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      server.on('error', (error) => console.error('[Server] Listener error:', error));
      resolve(server);
    });
  });
}

/**
 * Asked before binding: macOS lets a loopback listener sit beside another app's listener on every
 * address, which would take that app's local traffic instead of moving to the next port.
 */
function isAnswering(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (answered: boolean) => { socket.destroy(); resolve(answered); };
    socket.setTimeout(500, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

const inUse = (error: unknown) => (error as NodeJS.ErrnoException).code === 'EADDRINUSE';

/** Both loopback listeners on one port, or null when something else already has it. */
async function bind(app: Express, port: number): Promise<Listeners | null> {
  if (port && (await isAnswering('127.0.0.1', port) || await isAnswering(LOOPBACK_V6, port))) return null;
  let v4: http.Server;
  try {
    v4 = await listen(app, ipv4Host(open), port);
  } catch (error) {
    if (inUse(error)) return null;
    throw error;
  }
  try {
    return { v4, v6: await listen(app, LOOPBACK_V6, (v4.address() as net.AddressInfo).port) };
  } catch (error) {
    if (!inUse(error)) return { v4, v6: null }; // No IPv6 on this computer.
    v4.close();
    return null;
  }
}

/** Moves the IPv4 listener between loopback only and every address. The port stays the same. */
async function rebind(app: Express, enabled: boolean): Promise<void> {
  if (!listeners || enabled === open) return;
  listeners.v4.close();
  try {
    listeners.v4 = await listen(app, ipv4Host(enabled), activePort);
    open = enabled;
  } catch (error) {
    listeners.v4 = await listen(app, ipv4Host(open), activePort);
    throw error;
  }
  console.log(`[Server] Other devices on this network are ${enabled ? 'allowed' : 'not allowed'}`);
}

export async function startServer(): Promise<void> {
  const app = createApp();
  open = isNetworkAccessOn();
  const wanted = parseInt(process.env.PORT || '3001', 10);
  for (let attempt = 0; attempt < PORT_ATTEMPTS && !listeners; attempt += 1) {
    const port = wanted && wanted + attempt;
    listeners = await bind(app, port);
    if (!listeners) console.log(`[Server] Port ${port} in use, trying ${port + 1}`);
  }
  if (!listeners) throw new Error(`No free port from ${wanted} to ${wanted + PORT_ATTEMPTS - 1}`);
  activePort = (listeners.v4.address() as net.AddressInfo).port;
  unsubscribe = onNetworkAccessChange((enabled) => {
    const next = rebinding.then(() => rebind(app, enabled));
    rebinding = next.catch(() => {});
    return next;
  });
  console.log(`[Server] HTTP server running on http://localhost:${activePort}`);
}

export function stopServer(): void {
  unsubscribe?.();
  unsubscribe = null;
  closeLive();
  listeners?.v4.close();
  listeners?.v6?.close();
  listeners = null;
  console.log('[Server] HTTP server stopped');
}

export function getLocalIP(): string {
  return lanAddresses()[0] ?? '127.0.0.1';
}
