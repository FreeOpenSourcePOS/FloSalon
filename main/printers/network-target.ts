import * as dns from 'dns';
import * as net from 'net';
import * as os from 'os';

const PRIVATE = new net.BlockList();
PRIVATE.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE.addSubnet('169.254.0.0', 16, 'ipv4');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');
PRIVATE.addSubnet('fe80::', 10, 'ipv6');

const CLOUD_METADATA = new net.BlockList();
CLOUD_METADATA.addAddress('169.254.169.254', 'ipv4');
CLOUD_METADATA.addAddress('169.254.170.2', 'ipv4');
CLOUD_METADATA.addAddress('fd00:ec2::254', 'ipv6');

const LOOPBACK = new net.BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;

const PRIVATE_ONLY = 'Printer address must be on the local network (for example 192.168.1.50)';

function checkAddress(address: string): string | null {
  const ip = address.split('%')[0];
  const family = net.isIP(ip) === 6 ? 'ipv6' : 'ipv4';
  if (LOOPBACK.check(ip, family)) {
    // Tests print to a fake printer on this machine.
    return process.env.NODE_ENV === 'test' ? null : PRIVATE_ONLY;
  }
  if (!PRIVATE.check(ip, family) || CLOUD_METADATA.check(ip, family)) return PRIVATE_ONLY;
  const own = Object.values(os.networkInterfaces()).some((entries) =>
    entries?.some((entry) => entry.address.split('%')[0] === ip),
  );
  return own ? 'Printer address cannot be this computer' : null;
}

/** Returns why the target is refused, or null. A host name is checked again once it resolves. */
export function validateNetworkPrinterTarget(host: unknown, port: number): string | null {
  if (typeof host !== 'string' || !host.trim()) return 'ip_address is required for network printers';
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'port must be between 1 and 65535';
  const value = host.trim();
  if (net.isIP(value)) return checkAddress(value);
  return HOSTNAME.test(value) ? null : 'Invalid printer host or IP address';
}

/** Refuses to connect when a host name resolves to anything outside the local network. */
export function createValidatedPrinterLookup(resolver: typeof dns.lookup = dns.lookup): net.LookupFunction {
  return (hostname, options, callback) => {
    resolver(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0);
      const refused = addresses.length ? addresses.map((entry) => checkAddress(entry.address)).find(Boolean) : 'Printer host not found';
      if (refused) return callback(new Error(refused), '', 0);
      if (options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    });
  };
}
