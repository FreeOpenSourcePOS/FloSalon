/** Which names and addresses mean this computer, and which browser pages may call the API. */
import * as net from 'node:net';
import * as os from 'node:os';

/** The name FloSalon advertises on the local network while other devices are allowed. */
export const MDNS_HOST = 'flosalon.local';
/** `npm run dev:frontend` serves the interface here (see README). */
const DEV_ORIGIN = 'http://localhost:3000';

export function isLoopbackAddress(address: string | undefined): boolean {
  const ip = (address ?? '').replace(/^::ffff:/i, '');
  return ip === '::1' || (net.isIPv4(ip) && ip.startsWith('127.'));
}

/** Lower case, IPv6 compressed and without brackets, so two spellings of one name compare equal. */
function canonical(host: string): string | null {
  try {
    const bare = host.replace(/^\[|\]$/g, '').split('%')[0];
    return new URL(`http://${net.isIPv6(bare) ? `[${bare}]` : bare}`).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  } catch {
    return null;
  }
}

/** This computer's `.local` names: its own and the one FloSalon advertises. */
export function localNames(): string[] {
  const name = os.hostname().toLowerCase().replace(/\.$/, '');
  return [...new Set([name.endsWith('.local') ? name : `${name.split('.')[0]}.local`, MDNS_HOST])];
}

/** This computer's IPv4 addresses on its networks. */
export function lanAddresses(): string[] {
  const entries = Object.values(os.networkInterfaces()).flatMap((found) => found ?? [])
    .filter((entry) => entry.family === 'IPv4' && !entry.internal);
  return [...entries.filter(isShopNetwork), ...entries.filter((entry) => !isShopNetwork(entry))]
    .map((entry) => entry.address);
}

/** A VPN's own address, which the phones in the shop cannot reach, is a lone one or outside the home and office ranges. */
function isShopNetwork({ address, netmask }: os.NetworkInterfaceInfo): boolean {
  return /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(address) && netmask !== '255.255.255.255';
}

/**
 * A Host header naming anything else means a web page reached this server through a domain of its own
 * (DNS rebinding), so the request is refused.
 */
export function isAllowedHost(header: string | undefined): boolean {
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::\d{1,5})?$/i.exec(header ?? '');
  const host = match && canonical(match[1]);
  if (!host) return false;
  if (host === 'localhost' || isLoopbackAddress(host) || localNames().includes(host)) return true;
  return Object.values(os.networkInterfaces()).flatMap((entries) => entries ?? [])
    .some((entry) => canonical(entry.address) === host);
}

/** The interface FloSalon served itself (same host as the request), or the development server. */
export function isAllowedOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin || origin === DEV_ORIGIN) return true;
  return isAllowedHost(host) && origin.toLowerCase() === `http://${host!.toLowerCase()}`;
}
