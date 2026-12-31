import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs';
import { registerRoutes } from './routes';
import { corsOptions, requireAuth } from './middleware/auth';
import { getSettingValue } from './db';

let server: http.Server | null = null;
let app: Express;

const PORT = parseInt(process.env.PORT || '3001', 10);
const PORT_ATTEMPTS = 10;
let activePort = PORT;

/** The port in use, which differs from PORT when another app (FloCafe, for one) already holds it. */
export function getServerPort(): number {
  return activePort;
}

export function isServerRunning(): boolean {
  return server !== null;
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

export function startServer(): Promise<void> {
  return new Promise((resolve, reject) => {
    app = express();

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

    const frontendDir = getFrontendDir();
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

    server = app.listen(PORT, '0.0.0.0');
    server.on('listening', () => {
      const address = server?.address();
      if (address && typeof address === 'object') activePort = address.port;
      console.log(`[Server] HTTP server running on http://localhost:${activePort}`);
      resolve();
    });

    let attempt = 1;
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && attempt < PORT_ATTEMPTS) {
        const next = PORT + attempt;
        attempt += 1;
        console.log(`[Server] Port ${next - 1} in use, trying ${next}`);
        server?.listen(next, '0.0.0.0');
      } else {
        reject(err);
      }
    });
  });
}

export function stopServer(): void {
  if (server) server.close();
  console.log('[Server] HTTP server stopped');
}

export function getLocalIP(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    const iface = interfaces[name];
    if (!iface) continue;
    for (const alias of iface) {
      if (alias.family === 'IPv4' && !alias.internal) {
        return alias.address;
      }
    }
  }
  return '127.0.0.1';
}
