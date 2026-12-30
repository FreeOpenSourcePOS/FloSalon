process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { startApp } = require('./helpers/app.cjs');
const { SupportTicketService, supportTickets } = require('../dist/main/services/support-tickets');
const { verifySignedHeaders } = require('../dist/main/services/cloud-signer');

const sha = (value) => createHash('sha256').update(value).digest('hex');
const KEY = 'fac_live_test-key';

/** Behaves like FloAdmin: registration, HMAC check, and one ticket per client_ticket_id. */
async function fakeCloud() {
  const cloud = { calls: [], tickets: new Map(), reply: null, key: KEY, hang: false };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      cloud.calls.push({ path: req.url, body, raw });
      if (cloud.hang) return;
      const send = (status, data, headers = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
        res.end(typeof data === 'string' ? data : JSON.stringify(data));
      };
      const scripted = cloud.reply?.(req.url, body);
      if (scripted) return send(...scripted);
      if (req.url === '/api/pos/register') {
        if (body.pos_hash !== `pos_${body.device_secret_hash.slice(0, 40)}`) return send(422, { error: 'identity' });
        cloud.posHash = body.pos_hash;
        return send(200, { store_id: '7', api_key: cloud.key, features: {} });
      }
      const check = verifySignedHeaders(req.headers, req.method, req.url, raw, cloud.key);
      if (!check.ok || check.posHash !== cloud.posHash) return send(401, { error: 'Unknown or inactive api_key' });
      if (!cloud.tickets.has(body.client_ticket_id)) cloud.tickets.set(body.client_ticket_id, `ABC-${1000 + cloud.tickets.size}`);
      send(200, { support_code: cloud.tickets.get(body.client_ticket_id), status: 'open' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  cloud.url = `http://127.0.0.1:${server.address().port}`;
  cloud.close = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  cloud.paths = () => cloud.calls.map((call) => call.path.split('/').pop());
  return cloud;
}

test('support tickets', async (t) => {
  const cloud = await fakeCloud();
  process.env.FLOSALON_CLOUD_URL = cloud.url;
  const app = await startApp();
  t.after(async () => { supportTickets.stop(); await app.close(); await cloud.close(); });
  const { call } = app;
  const db = app.db.getDatabase();
  const row = (id) => db.prepare('SELECT * FROM support_ticket_outbox WHERE client_ticket_id = ?').get(id);
  const until = async (label, check) => {
    for (let i = 0; i < 400; i += 1) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`timed out: ${label}`);
  };
  const submit = (body = {}, as) => call('POST', '/support-ticket', { subject: 'Printer', message: 'It stopped', ...body }, as);
  const offline = (enabled) => call('PUT', '/settings/offline-mode', { enabled });

  await call('PUT', '/settings/business', { business_name: 'Glow', email: 'desk@glow.example' });
  const staff = { name: 'Ravi', phone: '9123456780', password: 'ravi-pass', role: 'stylist' };
  assert.equal((await call('POST', '/staff', staff)).status, 201);
  const stylist = (await call('POST', '/auth/login', { identifier: '9123456780', password: 'ravi-pass' })).body.access_token;

  await t.test('stays silent until a ticket is submitted', async () => {
    supportTickets.start();
    await supportTickets.flush();
    assert.equal(cloud.calls.length, 0);
    assert.equal(app.db.getSettingValue('cloud_device_secret'), null);
  });

  await t.test('permissions and validation', async () => {
    assert.equal((await submit({}, 'bad-token')).status, 401);
    assert.equal((await call('GET', '/support-ticket', undefined, stylist)).status, 403);
    assert.equal((await call('POST', '/support-ticket/retry', {}, stylist)).status, 403);
    const profile = (await call('GET', '/support-ticket/profile', undefined, stylist)).body;
    assert.deepEqual([profile.contact_name, profile.contact_phone, profile.contact_email, profile.business_name, profile.country],
      ['Ravi', '+919123456780', 'desk@glow.example', 'Glow', 'IN']);
    for (const bad of [{ subject: ' ' }, { message: '' }, { client_ticket_id: 'x' }, { contact_email: 'nope' }, { contact_phone: '12' }]) {
      assert.equal((await submit(bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal(cloud.calls.length, 0);
  });

  await t.test('the first ticket registers the salon, then sends', async () => {
    const res = await submit({ category: 'printer', severity: 'high', include_diagnostics: false, log_tail: 'secret log' }, stylist);
    assert.equal(res.status, 202);
    assert.equal(res.body.status, 'queued');
    const id = res.body.client_ticket_id;
    await until('delivered', () => row(id).status === 'delivered');
    assert.deepEqual(cloud.paths(), ['register', 'support-ticket']);
    const [register, ticket] = cloud.calls.map((c) => c.body);
    assert.equal(register.store_type, 'salon');
    assert.equal(register.business.name, 'Glow');
    assert.equal(register.business.email, 'desk@glow.example');
    assert.equal(register.device_secret_hash, sha(app.db.getSettingValue('cloud_device_secret')));
    assert.equal('device_name' in register, false);
    assert.equal(ticket.event_code, 'support.printer');
    assert.equal(ticket.severity, 'high');
    assert.deepEqual(ticket.contact, { name: 'Ravi', email: 'desk@glow.example', phone: '+919123456780' });
    assert.equal('diagnostics' in ticket || 'log_tail' in ticket, false);

    const status = await call('GET', `/support-ticket/${id}/status`, undefined, stylist);
    assert.deepEqual(status.body, { client_ticket_id: id, status: 'delivered', support_code: 'ABC-1000', last_error: null });
    const [listed] = (await call('GET', '/support-ticket')).body.tickets;
    assert.equal(listed.support_code, 'ABC-1000');
    assert.equal(listed.category, 'printer');
    assert.ok(listed.delivered_at);

    // The same id again neither queues nor sends a second ticket.
    assert.equal((await submit({ client_ticket_id: id })).status, 202);
    await supportTickets.flush();
    assert.equal(cloud.calls.length, 2);
  });

  await t.test('diagnostics are opt-in and carry no secrets', async () => {
    const id = (await submit({
      include_diagnostics: true, contact_email: '',
      log_tail: 'start password="hunter2" flo_cn_0123456789abcdef01234567_AAAABBBBCCCC end',
    })).body.client_ticket_id;
    await until('delivered', () => row(id).status === 'delivered');
    assert.equal(cloud.paths().filter((p) => p === 'register').length, 1, 'registers once');
    const { raw, body } = cloud.calls.at(-1);
    assert.equal('email' in body.contact, false, 'an address cleared by the user stays cleared');
    assert.equal(body.diagnostics.schema_version, app.db.SCHEMA_VERSION);
    assert.ok(body.log_tail.startsWith('start ') && body.log_tail.endsWith(' end'));
    for (const secret of ['hunter2', 'AAAABBBBCCCC', KEY, app.db.getSettingValue('cloud_device_secret'), app.db.getSettingValue('jwt_secret'), require('node:os').hostname()]) {
      if (secret) assert.equal(raw.includes(secret), false);
    }
  });

  await t.test('waits in Offline mode', async () => {
    await offline(true);
    const before = cloud.calls.length;
    const id = (await submit()).body.client_ticket_id;
    await supportTickets.flush();
    assert.equal(cloud.calls.length, before);
    assert.equal(row(id).status, 'pending');
    assert.equal((await call('POST', '/support-ticket/retry', {})).body.code, 'offline_mode');
    await offline(false);
    await until('sent when Offline mode ends', () => row(id).status === 'delivered');

    // Switching Offline mode on cuts a request off without counting it as a failure.
    cloud.hang = true;
    const cut = (await submit()).body.client_ticket_id;
    await until('in flight', () => cloud.calls.some((c) => c.body.client_ticket_id === cut));
    await offline(true);
    await until('back in the queue', () => row(cut).status === 'pending');
    assert.equal(row(cut).attempt_count, 0);
    cloud.hang = false;
    await offline(false);
    await until('delivered later', () => row(cut).status === 'delivered');
  });

  await t.test('retries server failures with backoff', async () => {
    cloud.reply = () => [503, { error: 'down' }];
    const id = (await submit()).body.client_ticket_id;
    await until('first failure', () => row(id).attempt_count === 1);
    assert.equal(row(id).status, 'pending');
    assert.match(row(id).last_error, /503/);
    const wait = Date.parse(row(id).next_attempt_at) - Date.now();
    assert.ok(wait > 25_000 && wait <= 30_000, String(wait));
    const before = cloud.calls.length;
    await supportTickets.flush();
    assert.equal(cloud.calls.length, before, 'not before it is due');

    cloud.reply = () => [429, { error: 'slow' }, { 'Retry-After': '600' }];
    db.prepare('UPDATE support_ticket_outbox SET next_attempt_at = ? WHERE client_ticket_id = ?').run(new Date(Date.now() - 1000).toISOString(), id);
    supportTickets.flushNow();
    await until('second failure', () => row(id).attempt_count === 2);
    assert.ok(Date.parse(row(id).next_attempt_at) - Date.now() > 590_000, 'Retry-After is respected');

    cloud.reply = () => [200, '<html>Sign in to the Wi-Fi</html>'];
    await call('POST', '/support-ticket/retry', {});
    await until('a captive portal is not a delivery', () => row(id).attempt_count === 3);
    assert.equal(row(id).status, 'pending');

    cloud.reply = null;
    assert.equal((await call('POST', '/support-ticket/retry', {})).body.queued, 1);
    await until('delivered', () => row(id).status === 'delivered');
    assert.equal(row(id).last_error, null);
  });

  await t.test('a refused ticket stops, and does not block the next', async () => {
    let refused;
    cloud.reply = (path, body) => (body.subject === 'Refused' ? [400, { error: 'bad api_key=abcd1234' }] : null);
    refused = (await submit({ subject: 'Refused' })).body.client_ticket_id;
    const next = (await submit({ subject: 'Fine' })).body.client_ticket_id;
    await until('the second is delivered', () => row(next).status === 'delivered');
    assert.equal(row(refused).status, 'failed');
    assert.equal(row(refused).next_attempt_at, null);
    assert.match(row(refused).last_error, /400/);
    assert.equal(row(refused).last_error.includes('abcd1234'), false);
    cloud.reply = null;
    await call('POST', '/support-ticket/retry', {});
    await until('retried by hand', () => row(refused).status === 'delivered');
  });

  await t.test('a replaced key is fetched again', async () => {
    cloud.key = 'fac_live_second-key';
    const id = (await submit()).body.client_ticket_id;
    await until('rejected', () => row(id).attempt_count === 1);
    await call('POST', '/support-ticket/retry', {});
    await until('delivered', () => row(id).status === 'delivered');
    assert.equal(app.db.getSettingValue('cloud_api_key'), cloud.key);
  });

  await t.test('recovers a ticket cut off while sending', async () => {
    cloud.hang = true;
    const id = (await submit()).body.client_ticket_id;
    await until('in flight', () => cloud.calls.some((c) => c.body.client_ticket_id === id));
    supportTickets.stop();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(row(id).status, 'sending');
    cloud.hang = false;
    const restarted = new SupportTicketService();
    restarted.start();
    await until('delivered after a restart', () => row(id).status === 'delivered');
    restarted.stop();
  });

  await t.test('service settings stay private', async () => {
    const settings = (await call('GET', '/settings')).body.settings;
    assert.equal(Object.keys(settings).some((key) => key.startsWith('cloud_')), false);
  });
});

test('the server override is ignored in a packaged app', () => {
  const env = process.env.NODE_ENV;
  const realFetch = global.fetch;
  try {
    process.env.NODE_ENV = 'production';
    process.env.FLOSALON_CLOUD_URL = 'http://127.0.0.1:9';
    let asked = '';
    global.fetch = async (url) => { asked = String(url); throw new Error('blocked by the test'); };
    void new SupportTicketService().post('/x', '{}', {}).catch(() => undefined);
    assert.equal(asked, 'https://blue.flopos.com/x');
  } finally {
    process.env.NODE_ENV = env;
    global.fetch = realFetch;
  }
});
