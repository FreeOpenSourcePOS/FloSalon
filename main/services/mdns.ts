/** Advertises FloSalon as flosalon.local, only while other devices are allowed. */
import { Bonjour } from 'bonjour-service';
import { MDNS_HOST, lanAddresses } from '../security/local-network';

let bonjour: Bonjour | null = null;

export function syncMdns(enabled: boolean, port: number, version: string): void {
  if (!enabled) {
    stopMdns();
    return;
  }
  if (bonjour) return;
  try {
    bonjour = new Bonjour();
    bonjour.publish({ name: 'FloSalon', type: 'http', port, host: MDNS_HOST, txt: { version } });
    console.log(`[mDNS] Advertising ${MDNS_HOST}:${port}  (IP fallback: http://${lanAddresses()[0] ?? '127.0.0.1'}:${port})`);
  } catch (err) {
    console.warn('[mDNS] Could not start Bonjour:', err);
  }
}

export function stopMdns(): void {
  const active = bonjour;
  if (!active) return;
  bonjour = null;
  active.unpublishAll(() => active.destroy());
}
