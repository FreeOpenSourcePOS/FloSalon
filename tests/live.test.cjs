// Live updates on /api/live: who may connect, what is sent, when a connection ends, what gets published.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');

const { startApp } = require('./helpers/app.cjs');
const server = require('../dist/main/server');
const { LIVE_LIMITS, attachLive, closeLive, publish } = require('../dist/main/services/live');

const TOPICS = ['visits', 'tickets', 'schedule', 'staff', 'cash', 'stock'];
const DEFAULTS = { ...LIVE_LIMITS };
// Nothing here may hang, so every wait has a limit.
const options = { timeout: 30_000 };
const within = (promise, what, ms = 5000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`No ${what} within ${ms} ms`)), ms);
  promise.then((value) => { clearTimeout(timer); resolve(value); }, reject);
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let app, listener, port, remoteListener, remotePort;

function open({ to = port, path = '/api/live', headers = {} } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${to}${path}`, { headers });
  const messages = [];
  const waiting = [];
  ws.on('message', (data) => {
    const message = JSON.parse(data);
    if (waiting.length) waiting.shift()(message);
    else messages.push(message);
  });
  ws.on('error', () => {});
  const closed = new Promise((resolve) => ws.on('close', resolve));
  return {
    ws,
    messages,
    opened: () => within(new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); }), 'connection'),
    next: () => within(messages.length ? Promise.resolve(messages.shift()) : new Promise((resolve) => waiting.push(resolve)), 'message'),
    closed: () => within(closed, 'close'),
    send: (value) => ws.send(typeof value === 'string' ? value : JSON.stringify(value)),
  };
}

/** A signed-in connection, past its first message. */
async function join(token = app.token, where) {
  const client = open(where);
  await client.opened();
  client.send({ type: 'auth', token });
  assert.deepEqual(await client.next(), { type: 'changed', topics: TOPICS });
  return client;
}

const login = async () => (await app.call('POST', '/auth/login', { identifier: 'owner@example.com', password: 'owner-pass' })).body.access_token;

async function serve(remoteAddress) {
  const target = http.createServer(server.createApp(null));
  if (remoteAddress) target.on('connection', (socket) => Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress }));
  attachLive(target);
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  return target;
}

before(async () => {
  app = await startApp();
  listener = await serve();
  port = listener.address().port;
  remoteListener = await serve('192.168.1.20');
  remotePort = remoteListener.address().port;
});
beforeEach(() => { closeLive(); Object.assign(LIVE_LIMITS, DEFAULTS); });
after(async () => {
  closeLive();
  server.stopServer();
  for (const target of [listener, remoteListener]) { target.closeAllConnections(); target.close(); }
  await app.close();
});

test('nothing is sent before a good sign-in message, and a late or bad one ends the connection', options, async () => {
  LIVE_LIMITS.authMs = 300;
  const silent = open();
  await silent.opened();
  publish(['visits']);
  await silent.closed();
  assert.deepEqual(silent.messages, []);

  for (const first of ['nonsense', 'null', { type: 'auth' }, { type: 'auth', token: 'wrong' }, { type: 'hello', token: app.token }]) {
    const client = open();
    await client.opened();
    client.send(first);
    await client.closed();
    assert.deepEqual(client.messages, [], JSON.stringify(first));
  }

  const talkative = await join();
  talkative.send({ type: 'auth', token: app.token });
  await talkative.closed();
});

test('a saved change is told to everyone signed in, without any data', options, async () => {
  const clients = [await join(), await join()];
  assert.equal((await app.call('POST', '/customers', { name: 'Meena', phone: '98111 22333' })).status, 201);
  for (const client of clients) assert.deepEqual(await client.next(), { type: 'changed', topics: ['visits', 'tickets'] });

  publish(['schedule'], '2026-12-31');
  assert.deepEqual(await clients[0].next(), { type: 'changed', topics: ['schedule'], business_date: '2026-12-31' });
});

test('whatever can move stock says so', options, async () => {
  const client = await join();
  const product = (await app.call('POST', '/products', { name: 'Serum', price: 10, kind: 'retail', track_inventory: true, stock_quantity: 3 })).body.product;
  assert.deepEqual((await client.next()).topics, ['stock']);
  assert.equal((await app.call('POST', '/stock/adjust', { product_id: product.id, change: 1, reason: 'adjust' })).status, 201);
  assert.deepEqual((await client.next()).topics, ['stock']);
  assert.equal((await app.call('POST', '/orders', { items: [{ product_id: product.id }] })).status, 201);
  assert.deepEqual((await client.next()).topics, ['visits', 'tickets', 'stock']);
});

test('a refused, rolled-back or read-only request publishes nothing', options, async () => {
  const client = await join();
  assert.equal((await app.call('POST', '/customers', {})).status, 400);
  // The import replaces the tables, finds no owner and rolls all of it back.
  const rolledBack = await app.call('POST', '/db/import', { overwrite: true, data: { schema_version: '8', data: { settings: [], categories: [], products: [], users: [] } } });
  assert.equal(rolledBack.status, 400, JSON.stringify(rolledBack.body));
  assert.equal((await app.call('GET', '/customers')).status, 200);
  assert.equal((await app.call('POST', '/tax/preview', { items: [] })).status < 500, true);
  await sleep(200);
  assert.deepEqual(client.messages, []);
});

test('a session that ended gets nothing more: logged out, switched off, password changed', options, async () => {
  const database = app.db.getDatabase();
  const ends = [
    async (token) => { await app.call('POST', '/auth/logout', undefined, token); },
    async () => { database.prepare("UPDATE users SET is_active = 0 WHERE role = 'owner'").run(); },
    async () => { database.prepare("UPDATE users SET tokens_valid_after = datetime('now', '+1 minute') WHERE role = 'owner'").run(); },
  ];
  const restore = () => database.prepare("UPDATE users SET is_active = 1, tokens_valid_after = NULL WHERE role = 'owner'").run();
  for (const [index, end] of ends.entries()) {
    // Found on the next publish.
    const token = await login();
    const told = await join(token);
    await end(token);
    publish(['staff']);
    await told.closed();
    assert.deepEqual(told.messages, [], `publish ${index}`);
    restore();

    // And by the regular recheck when nothing is published.
    LIVE_LIMITS.recheckMs = 100;
    const other = await login();
    const idle = await join(other);
    await end(other);
    await idle.closed();
    assert.deepEqual(idle.messages, [], `recheck ${index}`);
    restore();
    LIVE_LIMITS.recheckMs = DEFAULTS.recheckMs;
  }
});

test('only the pages and addresses the API accepts may connect, and only on /api/live', options, async () => {
  const refused = async (where) => {
    const client = open(where);
    await assert.rejects(client.opened(), /403/, JSON.stringify(where));
  };
  await refused({ headers: { Origin: 'http://evil.com' } });
  await refused({ headers: { Origin: 'http://localhost:9999' } });
  await refused({ headers: { Host: 'evil.com' } });
  await refused({ path: '/api/other' });
  await refused({ path: '/' });
  for (const headers of [{ Origin: `http://127.0.0.1:${port}` }, { Origin: 'http://localhost:3000' }]) await join(app.token, { headers });

  const page = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.ok(page.headers.get('content-security-policy').includes(`connect-src 'self' ws://127.0.0.1:${port}/api/live;`));
});

test('a message over the size limit ends the connection', options, async () => {
  const client = open();
  await client.opened();
  client.send({ type: 'auth', token: 'x'.repeat(10_000) });
  assert.equal(await client.closed(), 1009);
});

test('signed-in connections are limited, and waiting ones cannot keep others out', options, async () => {
  LIVE_LIMITS.clients = 2;
  LIVE_LIMITS.waiting = 2;
  const idle = [open(), open()];
  for (const client of idle) await client.opened();
  const members = [await join(), await join()];
  await idle[0].closed();

  const extra = open();
  await extra.opened();
  extra.send({ type: 'auth', token: app.token });
  await extra.closed();
  assert.deepEqual(extra.messages, []);

  publish(['visits']);
  for (const client of members) assert.deepEqual((await client.next()).topics, ['visits']);
});

test('other devices connect only while allowed, and are cut off when that ends', options, async () => {
  const remote = { to: remotePort };
  await assert.rejects(open(remote).opened(), /403/);
  assert.equal((await app.call('PUT', '/settings/network-access', { enabled: true })).status, 200);
  const away = await join(app.token, remote);
  const here = await join();
  assert.equal((await app.call('PUT', '/settings/network-access', { enabled: false })).status, 200);
  await away.closed();
  publish(['visits']);
  assert.deepEqual((await here.next()).topics, ['visits']);
  await assert.rejects(open(remote).opened(), /403/);
});

test('a restored database and a stopped server close every connection', options, async () => {
  const restored = await join();
  app.db.notifyDatabaseReplaced();
  await restored.closed();

  await server.startServer();
  const running = await join(app.token, { to: server.getServerPort() });
  server.stopServer();
  await running.closed();
});
