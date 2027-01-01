/**
 * Content security policy for the static Next.js export. The export has inline scripts, so their
 * hashes are read from the built pages instead of allowing every inline script.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const INLINE_SCRIPT = /<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi;

export function inlineScriptHashes(directory: string): string[] {
  const hashes = new Set<string>();
  for (const name of fs.readdirSync(directory, { recursive: true }) as string[]) {
    if (!name.endsWith('.html')) continue;
    // The HTML parser turns CRLF into LF before a script is hashed.
    const html = fs.readFileSync(path.join(directory, name), 'utf8').replace(/\r\n?/g, '\n');
    for (const [, script] of html.matchAll(INLINE_SCRIPT)) {
      if (script) hashes.add(`'sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}'`);
    }
  }
  return [...hashes];
}

/** The policy for a request to `host`, which must be a Host header that `isAllowedHost` accepted. */
export function contentSecurityPolicy(frontendDir: string | null): (host: string) => string {
  const scripts = ['script-src', "'self'", ...(frontendDir ? inlineScriptHashes(frontendDir) : [])].join(' ');
  return (host) => [
    "default-src 'self'",
    scripts,
    // Toasts and menus set styles from script.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    // Older browsers do not count a WebSocket as 'self', so the live updates one is named.
    `connect-src 'self' ws://${host}/api/live`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
