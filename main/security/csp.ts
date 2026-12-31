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

export function contentSecurityPolicy(frontendDir: string | null): string {
  return [
    "default-src 'self'",
    ['script-src', "'self'", ...(frontendDir ? inlineScriptHashes(frontendDir) : [])].join(' '),
    // Toasts and menus set styles from script.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
