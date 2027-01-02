// Who can reach the server: Host and Origin checks, the content security policy, setup from this
// computer only, loopback until the owner allows other devices, port fallback and mDNS.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const published = [];
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request !== 'bonjour-service') return load.call(this, request, ...rest);
  return {
    Bonjour: class {
      publish(service) { published.push(service); }
      unpublishAll(done) { published.push('unpublished'); done(); }
      destroy() {}
    },
  };
};

const { startApp } = require('./helpers/app.cjs');
const server = require('../dist/main/server');
const { isAllowedHost, lanAddresses, localNames } = require('../dist/main/security/local-network');
const { inlineScriptHashes } = require('../dist/main/security/csp');
const { syncMdns } = require('../dist/main/services/mdns');

let app, port, site;
const INLINE = 'self.__next_f.push([1,"a"])';

function request({ host = '127.0.0.1', port: to = port, method = 'GET', path: url = '/api/health', headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port: to, method, path: url, headers: { 'Content-Type': 'application/json', ...headers }, agent: false }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}
const listen = (target, host, at = 0) => new Promise((resolve, reject) => {
  target.once('error', reject);
  target.listen(at, host, () => resolve(target.address().port));
});

before(async () => {
  app = await startApp({ setup: false });
  site = fs.mkdtempSync(path.join(os.tmpdir(), 'flosalon-site-'));
  fs.mkdirSync(path.join(site, 'pos'));
  fs.writeFileSync(path.join(site, 'index.html'), '<script src="/a.js"></script>');
  fs.writeFileSync(path.join(site, 'pos/index.html'), `<script>${INLINE}</script><script id="x">\r\nb()</script>`);
});
after(async () => {
  server.stopServer();
  await app.close();
  fs.rmSync(site, { recursive: true, force: true });
});

test('setup works only from this computer, whatever a forwarded header says', async (t) => {
  app.db.upsertSettings({ network_access: '1' }); // So the request gets as far as the route.
  const listener = http.createServer(server.createApp(null));
  let from = '192.168.1.20';
  listener.on('connection', (socket) => Object.defineProperty(socket, 'remoteAddress', { value: from }));
  const to = await listen(listener, '127.0.0.1');
  t.after(() => listener.close());
  const setup = () => request({
    port: to, method: 'POST', path: '/api/auth/setup/initialize',
    headers: { 'X-Forwarded-For': '127.0.0.1', 'X-Real-IP': '127.0.0.1', Forwarded: 'for=127.0.0.1' },
    body: { name: 'Asha', email: 'owner@example.com', password: 'owner-pass', country: 'IN', recovery_pin: '482915', terms_accepted: true },
  });
  for (const address of ['192.168.1.20', '::ffff:192.168.1.20', 'fe80::1', undefined]) {
    from = address;
    assert.equal((await setup()).status, 403, String(address));
  }
  app.db.upsertSettings({ network_access: '0' });
  from = '192.168.1.20';
  assert.equal((await setup()).status, 403);
  assert.equal(app.db.getDatabase().prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
  from = '::ffff:127.0.0.1';
  assert.equal((await setup()).status, 200);
});

test('only this computer is accepted as the Host, and only its own pages as the Origin', async (t) => {
  const listener = http.createServer(server.createApp(null));
  t.after(() => listener.close());
  port = await listen(listener, '127.0.0.1');
  const names = ['localhost', `localhost:${port}`, 'LOCALHOST.', '127.0.0.1', '[::1]:3001', ...localNames(), ...lanAddresses()];
  for (const host of names) assert.equal((await request({ headers: { Host: host } })).status, 200, host);
  for (const host of [
    'evil.com', `evil.com:${port}`, 'localhost.evil.com', '127.0.0.1.evil.com', '127.evil.com', 'attacker.local',
    'localhost@evil.com', 'evil.com/localhost', '0.0.0.0', '8.8.8.8', ' ', // Node fills in an empty Host itself, so a blank one.
  ])assert.equal((await request({ headers: { Host: host } })).status, 403, host);
  assert.equal(isAllowedHost(undefined), false);

  const allowed = async (origin) => (await request({ headers: { Host: `localhost:${port}`, Origin: origin } })).headers['access-control-allow-origin'];
  for (const origin of [`http://localhost:${port}`, 'http://localhost:3000']) assert.equal(await allowed(origin), origin);
  for (const origin of ['http://evil.com', 'http://other.local', 'http://192.168.1.9', 'http://localhost:9999', `https://localhost:${port}`, 'null']) {
    assert.equal(await allowed(origin), undefined, origin);
  }
});

test('pages get a policy that allows their own inline scripts and no others', async (t) => {
  const hash = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
  assert.deepEqual(inlineScriptHashes(site).sort(), [hash(INLINE), hash('\nb()')].sort());
  const listener = http.createServer(server.createApp(site));
  const to = await listen(listener, '127.0.0.1');
  t.after(() => listener.close());
  for (const url of ['/', '/pos/', '/api/health']) {
    const { status, headers } = await request({ port: to, path: url });
    assert.equal(status, 200, url);
    const script = headers['content-security-policy'].split('; ').find((part) => part.startsWith('script-src'));
    assert.ok(script.includes(hash(INLINE)) && !script.includes('unsafe'), script);
  }
});

test('an address phones in the shop can reach comes before those of a VPN', (t) => {
  const at = (address, netmask = '255.255.255.0') => [{ address, netmask, family: 'IPv4', internal: false }];
  t.mock.method(os, 'networkInterfaces', () => ({
    lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
    utun4: at('100.64.0.15', '255.255.255.255'), utun5: at('10.8.0.2', '255.255.255.255'), en0: at('192.168.29.241'), en1: at('172.20.1.5'),
  }));
  assert.deepEqual(lanAddresses(), ['192.168.29.241', '172.20.1.5', '100.64.0.15', '10.8.0.2']);
});

test('loopback only until the owner allows other devices, and data stays', async (t) => {
  await server.startServer();
  port = server.getServerPort();
  const [lan] = lanAddresses();
  const login = await request({ method: 'POST', path: '/api/auth/login', body: { email: 'owner@example.com', password: 'owner-pass' } });
  const headers = { Authorization: `Bearer ${JSON.parse(login.text).access_token}` };
  const set = (enabled, host) => request({ host, method: 'PUT', path: '/api/settings/network-access', headers, body: { enabled } });

  for (const host of ['127.0.0.1', '::1', 'localhost']) assert.equal((await request({ host })).status, 200, host);
  if (lan) await assert.rejects(request({ host: lan }), /ECONNREFUSED/);
  else t.diagnostic('No network: the LAN address was not tried');

  assert.equal((await request({ method: 'PUT', path: '/api/settings/network_access', headers, body: { value: '1' } })).status, 404);
  assert.equal((await set('yes')).status, 400);
  const on = await set(true);
  assert.equal(on.status, 200, on.text);
  assert.ok(JSON.parse(on.text).addresses.includes(`http://flosalon.local:${port}`));
  assert.equal(server.getServerPort(), port);
  const { phone } = JSON.parse(on.text);
  if (lan) {
    assert.equal(phone.address, `http://${lan}:${port}`);
    assert.match(phone.qr_data_url, /^data:image\/png;base64,/);
    assert.equal(JSON.parse((await request({ path: '/api/settings/network-access', headers })).text).phone.address, phone.address);
  } else assert.equal(phone, undefined);
  for (const host of ['127.0.0.1', '::1', ...(lan ? [lan] : [])]) assert.equal((await request({ host })).status, 200, host);
  const exported = JSON.parse((await request({ path: '/api/db/export', headers })).text);
  assert.ok(!exported.data.settings.some((row) => row.key === 'network_access'));

  // Turned off from the other device itself: it still gets its answer.
  const off = await set(false, lan ?? '127.0.0.1');
  assert.equal(off.status, 200);
  assert.equal(JSON.parse(off.text).phone, undefined);
  if (lan) await assert.rejects(request({ host: lan }), /ECONNREFUSED/);
  for (const host of ['127.0.0.1', '::1']) assert.equal((await request({ host })).status, 200, host);
  assert.equal((await request({ path: '/api/auth/me', headers })).status, 200);
  server.stopServer();
});

test('a port another app holds on either loopback address or on every address is left alone', async () => {
  for (const host of ['0.0.0.0', '127.0.0.1', '::1']) {
    const other = net.createServer((socket) => socket.destroy());
    const taken = await listen(other, host);
    process.env.PORT = String(taken);
    await server.startServer();
    assert.notEqual(server.getServerPort(), taken, host);
    assert.equal((await request({ host: '::1', port: server.getServerPort() })).status, 200);
    server.stopServer();
    other.close();
  }
  process.env.PORT = '0';
});

test('flosalon.local is advertised only while other devices are allowed', () => {
  syncMdns(false, 3001, '1');
  assert.deepEqual(published, []);
  syncMdns(true, 3001, '1');
  syncMdns(true, 3001, '1');
  syncMdns(false, 3001, '1');
  assert.equal(published.length, 2);
  assert.deepEqual([published[0].host, published[0].port, published[1]], ['flosalon.local', 3001, 'unpublished']);
});
