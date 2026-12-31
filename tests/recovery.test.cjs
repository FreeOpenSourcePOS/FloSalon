const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { startApp } = require('./helpers/app.cjs');

const pause = () => new Promise((resolve) => setTimeout(resolve, 1100));
const body = (identifier, pin, password = 'new-pass') => ({ identifier, pin, password });

test('the recovery PIN resets an owner password and signs out other sessions', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { call } = app;
  const old = app.token;
  const recover = (...args) => call('POST', '/auth/recover-password', body(...args), '');
  await call('POST', '/staff', { name: 'Mia', email: 'mia@example.com', password: 'mia-pass', role: 'manager' });
  const asManager = (await call('POST', '/auth/login', { identifier: 'mia@example.com', password: 'mia-pass' })).body.access_token;
  assert.equal((await call('PUT', '/auth/recovery-pin', { current_password: 'mia-pass', pin: '482915' }, asManager)).status, 403);

  const wrong = await recover('owner@example.com', '000001');
  const unknown = await recover('nobody@example.com', '482915');
  const notOwner = await recover('mia@example.com', '482915');
  assert.equal(wrong.status, 400);
  assert.deepEqual(unknown, wrong);
  assert.deepEqual(notOwner, wrong);

  await pause();
  assert.equal((await recover('9876543210', '482915')).status, 200);
  assert.equal((await call('GET', '/auth/me', undefined, old)).status, 401);
  assert.equal((await call('POST', '/auth/login', { identifier: 'owner@example.com', password: 'owner-pass' })).status, 401);
  const signedIn = await call('POST', '/auth/login', { identifier: 'owner@example.com', password: 'new-pass' });
  assert.equal(signedIn.status, 200);
  const token = signedIn.body.access_token;

  // The PIN and its hash stay in the database.
  const stored = () => app.db.getDatabase().prepare("SELECT recovery_pin_hash AS hash FROM users WHERE role = 'owner'").get().hash;
  const hash = stored();
  for (const route of ['/auth/me', '/staff', `/staff/${signedIn.body.user.id}`, '/settings', '/db/export', '/auth/recovery-pin']) {
    const text = JSON.stringify((await call('GET', route, undefined, token)).body);
    assert.ok(!text.includes(hash) && !text.includes('482915') && !text.includes('recovery_pin_hash'), route);
  }
  const download = await fetch(`${app.base}/db/download`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(download.status, 200);
  const bytes = Buffer.from(await download.arrayBuffer());
  assert.ok(!bytes.includes(hash));
  const file = path.join(path.dirname(app.db.getDbPath()), 'download.db');
  fs.writeFileSync(file, bytes);
  const copy = new Database(file);
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM users WHERE recovery_pin_hash IS NOT NULL').get().n, 0);
  copy.close();
  fs.rmSync(file);

  // An import keeps the PIN, which exports leave out.
  const data = (await call('GET', '/db/export', undefined, token)).body;
  assert.equal((await call('POST', '/db/import', { data, overwrite: true }, token)).status, 200);
  assert.equal(stored(), hash);

  assert.equal((await call('PUT', '/auth/recovery-pin', { current_password: 'nope', pin: '739104' }, token)).status, 400);
  assert.equal((await call('PUT', '/auth/recovery-pin', { current_password: 'new-pass', pin: '123456' }, token)).status, 400);
  assert.equal((await call('PUT', '/auth/recovery-pin', { current_password: 'new-pass', pin: '739104' }, token)).status, 200);
  assert.equal((await recover('owner@example.com', '482915')).status, 400);
  assert.equal((await recover('owner@example.com', '739104', 'third-pass')).status, 200);
});

test('wrong attempts lock recovery, even after a restart', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const recover = (identifier, pin) => app.call('POST', '/auth/recover-password', body(identifier, pin), '');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await recover(attempt % 2 ? 'nobody@example.com' : 'owner@example.com', '000001')).status, 400);
  }
  assert.equal((await recover('owner@example.com', '482915')).status, 429);
  assert.equal((await recover('nobody@example.com', '482915')).status, 429);
  app.db.closeDatabase();
  app.db.initDatabase();
  assert.equal((await recover('owner@example.com', '482915')).status, 429);
  // The settings API does not show the count.
  assert.ok(!('recovery_attempts' in (await app.call('GET', '/settings')).body.settings));

  app.db.upsertSettings({ recovery_attempts: JSON.stringify({ failures: 5, lockedUntil: Date.now() - 1 }) });
  assert.equal((await recover('owner@example.com', '482915')).status, 200);
});

test('a salon without a recovery PIN keeps working', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  app.db.getDatabase().exec('UPDATE users SET recovery_pin_hash = NULL');
  assert.equal((await app.call('POST', '/auth/login', { identifier: 'owner@example.com', password: 'owner-pass' })).status, 200);
  assert.deepEqual((await app.call('GET', '/auth/recovery-pin')).body, { set: false });
  assert.equal((await app.call('POST', '/auth/recover-password', body('owner@example.com', '482915'), '')).status, 400);
});
