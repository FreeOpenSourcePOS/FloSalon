// FloConnect against a fake relay: opt-in, enrolment, both pairing routes, encrypted reports, revocation, Offline mode.
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { createECDH, hkdfSync, randomBytes } = require('node:crypto');
const realWs = require('ws');
const realHttps = require('node:https');

const relay = { port: 0, conn: null, connections: 0, authorization: '', seen: [], raw: [], opens: 0, devices: [], waiting: new Map() };
const enrolCalls = [];
let enrolStatus = 201;
let socketUrl = '';

// The app only dials public wss:// and https:// hosts, so both are redirected here.
class RelaySocket extends realWs.WebSocket {
  constructor(url, { lookup, ...options }) {
    socketUrl = url;
    if (typeof lookup !== 'function') throw new Error('the socket must pin public addresses');
    super(url.replace(/^wss:\/\/[^/]+/, `ws://127.0.0.1:${relay.port}`), options);
  }
}
const hex = (bytes) => randomBytes(bytes).toString('hex');
function enrolRequest(url, options, callback) {
  const req = new EventEmitter();
  req.end = (raw) => setImmediate(() => {
    enrolCalls.push({ url: String(url), body: JSON.parse(raw), lookup: options.lookup });
    const storeId = hex(12);
    const res = Object.assign(new EventEmitter(), { statusCode: enrolStatus, headers: { 'retry-after': '120' }, destroy() {} });
    callback(res);
    res.emit('data', Buffer.from(JSON.stringify(enrolStatus === 201
      ? { store_id: storeId, credential: `flo_cn_${storeId}_${randomBytes(32).toString('base64url')}` }
      : { error: { code: 'enrol_capped' } })));
    res.emit('end');
  });
  return req;
}
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'ws') return { ...realWs, WebSocket: RelaySocket };
  if (request === 'node:https') return { ...realHttps, request: enrolRequest };
  return load.call(this, request, ...rest);
};

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp } = require('./helpers/app.cjs');
const shared = require('../dist/shared/connect-protocol');
const { connectConnector } = require('../dist/main/services/connect/connector');
const { clearEnrollFailure } = require('../dist/main/services/connect/enroll');
const { readCredential, readKeys } = require('../dist/main/services/connect/credential');
const { open } = require('../dist/main/services/connect/crypto');
const { runLiveReport } = require('../dist/main/services/live-reports');
const { publicLookup } = require('../dist/main/security/outbound-url');
const { b64u, fromB64u } = shared;

function onFrame(socket, text) {
  relay.raw.push(text);
  if (text === 'ping') return socket.send('pong');
  const frame = JSON.parse(text);
  if (frame.type === 'reply') {
    relay.waiting.get(frame.re)?.(frame);
    return relay.waiting.delete(frame.re);
  }
  relay.seen.push(frame);
  const reply = (payload) => socket.send(JSON.stringify({ v: 1, type: 'reply', re: frame.id, ok: true, payload }));
  if (frame.type === 'hello') return reply({ server_time: Date.now(), min_proto: 1, devices: relay.devices });
  if (frame.type === 'pair.decision') return reply({ ok: true });
  if (frame.type === 'devices.list') return reply({ devices: relay.devices });
  if (frame.type === 'device.revoke') return reply({ revoked: 1 });
  if (frame.type === 'pair.open') {
    relay.opens += 1;
    const store = relay.authorization.split('_')[2];
    return reply({
      code: `${relay.opens + 1}K3M9Q2X`,
      qr: `flo://pair?s=${store}&p=${randomBytes(16).toString('base64url')}&h=${new URL(socketUrl).host}`,
      expires_at: Date.now() + 300_000,
    });
  }
}
const last = (type) => relay.seen.filter((frame) => frame.type === type).at(-1)?.payload;
/** Sends a request to the POS, as the relay does on behalf of a phone. */
function ask(type, payload) {
  const id = hex(8);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no reply to ${type}`)), 5000);
    relay.waiting.set(id, (frame) => { clearTimeout(timer); resolve(frame); });
    relay.conn.send(JSON.stringify({ v: 1, id, type, payload }));
  });
}
async function until(label, check) {
  for (let i = 0; i < 800; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out: ${label}`);
}

test('FloConnect', async (t) => {
  const wss = new realWs.WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => wss.on('listening', resolve));
  relay.port = wss.address().port;
  wss.on('connection', (socket, request) => {
    relay.conn = socket;
    relay.connections += 1;
    relay.authorization = request.headers.authorization;
    socket.on('message', (data) => onFrame(socket, data.toString()));
    socket.on('close', () => { if (relay.conn === socket) relay.conn = null; });
  });
  const app = await startApp();
  t.after(async () => { connectConnector.stop(); wss.close(); await app.close(); });
  const { call } = app;
  const status = async () => (await call('GET', '/connect/status')).body;
  const connected = () => relay.conn && connectConnector.status().connection === 'connected';
  const settingsDump = () => JSON.stringify(app.db.getDatabase().prepare('SELECT * FROM settings').all());
  for (const [name, role] of [['mia', 'manager'], ['ravi', 'stylist']]) {
    await call('POST', '/staff', { name, email: `${name}@example.com`, password: 'their-pass', role });
  }
  const login = async (name) => (await call('POST', '/auth/login', { identifier: `${name}@example.com`, password: 'their-pass' })).body.access_token;
  const manager = await login('mia');
  const stylist = await login('ravi');

  await t.test('is off by default and closed to other roles', async () => {
    connectConnector.start();
    assert.equal((await status()).connection, 'disabled');
    for (const [method, url, body] of [
      ['GET', '/connect/status'], ['PUT', '/connect/enabled', { enabled: true }], ['PUT', '/connect/server', { url: 'https://a.example.com' }],
      ['POST', '/connect/pairing', {}], ['POST', '/connect/pairing/decision', {}], ['GET', '/connect/devices'],
      ['DELETE', '/connect/devices'], ['DELETE', '/connect/devices/0123456789abcdef'],
    ]) assert.equal((await call(method, url, body, stylist)).status, 403, `${method} ${url}`);
    assert.equal((await call('GET', '/connect/status', undefined, manager)).status, 200);
    assert.equal((await call('PUT', '/connect/enabled', { enabled: true }, manager)).status, 403);
    assert.equal((await call('PUT', '/connect/enabled', { enabled: 'yes' })).status, 400);
    for (const url of ['http://a.example.com', 'https://127.0.0.1', 'https://localhost', 'https://a.example.com/x', '']) {
      assert.equal((await call('PUT', '/connect/server', { url })).body.code, 'invalid_server_url', url);
    }
    assert.equal((await call('PUT', '/connect/server', { url: 'https://Relay.Example.com/' })).body.server_url, 'https://relay.example.com');
    await call('PUT', '/settings/offline-mode', { enabled: true });
    const refused = await call('PUT', '/connect/enabled', { enabled: true });
    assert.deepEqual([refused.status, refused.body.code], [409, 'offline_mode']);
    await call('PUT', '/settings/offline-mode', { enabled: false });
    assert.equal(enrolCalls.length + relay.connections, 0);
  });

  let storeId;
  await t.test('enrols as FloSalon and connects', async () => {
    enrolStatus = 503;
    const full = (await call('PUT', '/connect/enabled', { enabled: true })).body;
    assert.deepEqual([full.enabled, full.connection, full.last_error], [true, 'not_enrolled', 'enrol_capped']);
    assert.ok(full.retry_at > Date.now() + 60_000);
    assert.equal(enrolCalls.length, 1);

    enrolStatus = 201;
    clearEnrollFailure();
    connectConnector.reconcile();
    await until('connected', connected);
    const { url, body, lookup } = enrolCalls[1];
    assert.equal(url, 'https://relay.example.com/v1/enroll');
    assert.deepEqual([body.product, body.proto, body.name], ['flosalon', 1, 'Test Salon']);
    assert.equal(lookup, publicLookup);
    assert.equal(socketUrl, 'wss://relay.example.com/v1/pos/connect?proto=1');
    const credential = readCredential();
    storeId = credential.storeId;
    assert.equal(relay.authorization, `Bearer ${credential.credential}`);
    assert.equal(settingsDump().includes(credential.credential), false);
    const hello = last('hello');
    assert.deepEqual([hello.app, hello.report_contract], ['flosalon', [1]]);
    assert.deepEqual(hello.profile, {
      name: 'Test Salon', currency: 'INR', symbol: '₹', locale: 'en-IN', timezone: 'Asia/Kolkata', business_day_start: '00:00',
    });
  });

  /** What a paired phone does: ask for a report and decrypt the answer. */
  async function phoneReport({ deviceId, kDev, keyId }, query) {
    const rid = b64u(new Uint8Array(randomBytes(16)));
    const reply = await ask('report.get', { rid, device_id: deviceId, kid: keyId, query });
    if (!reply.ok) return { error: reply.error.code };
    assert.equal(reply.payload.enc, 1);
    const read = async (asked) => JSON.parse(Buffer.from(
      open(kDev, fromB64u(reply.payload.n), fromB64u(reply.payload.ct), await shared.reportAad(storeId, deviceId, keyId, rid, asked)),
    ).toString()).result;
    return { read };
  }

  await t.test('limits how many reports a relay can ask for', async () => {
    const asked = { deviceId: 'bbbbbbbbbbbbbbbb', keyId: 'none' };
    const query = { view: 'dashboard' };
    connectConnector.reportTimes = Array(120).fill(Date.now());
    assert.equal((await phoneReport(asked, query)).error, 'rate_limited');
    connectConnector.reportTimes = [];
    connectConnector.reportsInFlight = 4;
    assert.equal((await phoneReport(asked, query)).error, 'busy');
    connectConnector.reportsInFlight = 0;
    assert.equal((await phoneReport(asked, query)).error, 'not_found');
    assert.equal(connectConnector.reportsInFlight, 0);
  });

  let phone;
  await t.test('pairs a phone by QR code and answers its reports', async () => {
    assert.equal((await call('POST', '/connect/pairing', {}, stylist)).status, 403);
    const { pairing } = (await call('POST', '/connect/pairing', {}, manager)).body;
    assert.match(pairing.qr_data_url, /^data:image\/png;base64,/);
    const secret = new URL(pairing.qr).searchParams.get('k');
    const { wrapped_key: wrappedKey, key_id: keyId } = last('pair.open');
    const wrapKey = new Uint8Array(hkdfSync('sha256', fromB64u(secret), shared.wrapSaltQr(storeId, keyId), 'floconnect-wrap-v1', 32));
    const wrapped = fromB64u(wrappedKey);
    const kDev = open(wrapKey, wrapped.slice(0, 12), wrapped.slice(12), shared.wrapAadQr(storeId, keyId));
    assert.equal(await shared.keyId(kDev), keyId);
    phone = { deviceId: 'aaaaaaaaaaaaaaaa', kDev, keyId };
    relay.conn.send(JSON.stringify({
      v: 1, id: hex(8), type: 'device.event',
      payload: { kind: 'paired', device: { device_id: phone.deviceId, name: 'Phone', platform: 'ios', key_id: keyId } },
    }));
    await until('key bound', () => readKeys(storeId).devices[phone.deviceId]);
    assert.equal((await status()).pairing, null, 'the code is used up');
    const everything = relay.raw.join('') + settingsDump();
    assert.equal(everything.includes(secret) || everything.includes(b64u(kDev)), false, 'the relay and the database never see the keys');

    const db = app.db.getDatabase();
    db.prepare("INSERT INTO orders (order_number) VALUES ('T-1')").run();
    db.prepare("INSERT INTO bills (bill_number, order_id, paid_amount, payment_status, payment_details, paid_at) VALUES ('B-1', 1, 750, 'paid', ?, ?)")
      .run(JSON.stringify([{ method: 'upi', amount: 750 }]), app.db.now());
    const { today } = require('../dist/main/services/store-context').storeContext();
    db.prepare("INSERT INTO payments (bill_id, kind, method, amount, at, business_date) VALUES (1, 'payment', 'upi', 750, ?, ?)")
      .run(app.db.now(), today);
    for (const query of [
      { view: 'dashboard' }, { view: 'hourly' }, { view: 'sales', range: 'last7', group_by: 'day' },
      { view: 'items', range: 'last7', sort_by: 'qty', limit: 5 }, { view: 'payments', range: 'last30' },
    ]) {
      const result = await (await phoneReport(phone, query)).read(query);
      assert.deepEqual(result, JSON.parse(JSON.stringify(runLiveReport(query, new Date(result.meta.generated_at)))));
      if (query.view === 'dashboard') assert.equal(result.total_sales, 750);
      if (query.view === 'payments') await assert.rejects(async () => (await phoneReport(phone, query)).read({ view: 'dashboard' }));
    }
    assert.equal((await phoneReport(phone, { view: 'nonsense' })).error, 'bad_request');
    assert.equal((await phoneReport({ ...phone, deviceId: 'bbbbbbbbbbbbbbbb' }, { view: 'dashboard' })).error, 'not_found');
  });

  await t.test('pairs a phone by code after the owner compares the number', async () => {
    const { code } = (await call('POST', '/connect/pairing', {})).body.pairing;
    const device = { attempt_id: storeId + hex(8), device_id: hex(8), device_name: 'Ana’s Phone', platform: 'android' };
    const claim = await ask('pair.claim', device);
    assert.equal(claim.ok, true);
    assert.equal((await status()).attempt.sas, null);
    const decide = (approve) => call('POST', '/connect/pairing/decision', { attempt_id: device.attempt_id, approve });
    assert.equal((await decide(true)).status, 409, 'not before the number is shown');

    const ctx = shared.pairCtx({
      proto: 1, host: 'relay.example.com', storeId, deviceId: device.device_id, code, deviceName: device.device_name, platform: device.platform,
    });
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const pka = new Uint8Array(ecdh.getPublicKey());
    const na = new Uint8Array(randomBytes(16));
    const { payload } = await ask('pair.reveal', { attempt_id: device.attempt_id, pka: b64u(pka), na: b64u(na) });
    const pkb = fromB64u(payload.pkb);
    const nb = fromB64u(payload.nb);
    assert.equal(Buffer.from(await shared.commitment(ctx, pkb, nb)).toString('hex'), claim.payload.commit);
    const transcript = await shared.transcriptHash(ctx, pka, pkb, na, nb);
    assert.equal((await status()).attempt.sas, await shared.sas(transcript));
    assert.equal((await decide(true)).status, 200);

    const { wrapped_key: wrappedKey, key_id: keyId } = last('pair.decision');
    const wrapKey = new Uint8Array(hkdfSync('sha256', ecdh.computeSecret(pkb), transcript, 'floconnect-wrap-v2', 32));
    const wrapped = fromB64u(wrappedKey);
    const kDev = open(wrapKey, wrapped.slice(0, 12), wrapped.slice(12), shared.wrapAadManual(storeId, device.device_id, keyId));
    const query = { view: 'payments', range: 'last7' };
    const result = await (await phoneReport({ deviceId: device.device_id, kDev, keyId }, query)).read(query);
    assert.equal(result.total, 750);
    relay.devices = [
      { device_id: phone.deviceId, name: 'Phone', platform: 'ios', key_id: phone.keyId, created_at: 1, last_used_day: null },
      { device_id: device.device_id, name: device.device_name, platform: 'android', key_id: keyId, created_at: 2, last_used_day: null },
    ];
    assert.equal((await call('GET', '/connect/devices')).body.devices.length, 2);
  });

  await t.test('a revoked phone gets nothing more', async () => {
    assert.deepEqual((await call('DELETE', `/connect/devices/${phone.deviceId}`)).body, { revoked: 1 });
    assert.equal(last('device.revoke').device_id, phone.deviceId);
    assert.equal((await phoneReport(phone, { view: 'dashboard' })).error, 'not_found');
    relay.devices = relay.devices.slice(1);
    assert.equal(Object.keys(readKeys(storeId).devices).length, 1);
  });

  await t.test('Offline mode, a block by the server, and turning it off', async () => {
    await call('PUT', '/settings/offline-mode', { enabled: true });
    await until('closed', () => !relay.conn);
    assert.equal((await status()).connection, 'offline_mode');
    await call('PUT', '/settings/offline-mode', { enabled: false });
    await until('reconnected', connected);
    relay.conn.close(shared.CloseCode.Blocked, 'blocked');
    await until('blocked', () => connectConnector.status().connection === 'blocked');
    await call('PUT', '/connect/enabled', { enabled: false });
    assert.equal((await status()).connection, 'disabled');
    await call('PUT', '/connect/enabled', { enabled: true });
    await until('connected again', connected);
    assert.equal(enrolCalls.length, 2, 'the store keeps its enrolment');
    connectConnector.stop();
    await until('stopped', () => !relay.conn);
    assert.equal(fs.existsSync(path.join(require('electron').app.getPath(), 'connect-credential.bin')), true);
  });
});
