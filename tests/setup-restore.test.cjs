const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { startApp } = require('./helpers/app.cjs');

const leftovers = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('flosalon-restore-')).sort();

async function upload(app, bytes, type = 'application/octet-stream') {
  const res = await fetch(`${app.base}/auth/setup/restore`, { method: 'POST', headers: { 'Content-Type': type }, body: bytes });
  return { status: res.status, body: await res.json() };
}

/** A backup of a set-up salon, leaving the database without users again. */
async function makeBackup(app) {
  const res = await app.call('POST', '/auth/setup/initialize', {
    name: 'Asha', email: 'owner@example.com', password: 'owner-pass', business_name: 'Backed Up', country: 'IN',
    recovery_pin: '482915', terms_accepted: true, starting_data: 'empty',
  });
  assert.equal(res.status, 200);
  const file = path.join(path.dirname(app.db.getDbPath()), 'good.db');
  await app.db.createBackup(file);
  const bytes = fs.readFileSync(file);
  app.db.getDatabase().exec('DELETE FROM users');
  app.db.upsertSettings({ business_name: 'Fresh' });
  return { file, bytes };
}

/** The bytes of the backup after `sql` has run on a copy of it. */
function altered(file, sql) {
  const copy = `${file}.altered`;
  fs.copyFileSync(file, copy);
  const db = new Database(copy);
  db.pragma('foreign_keys = OFF');
  db.exec(sql);
  db.close();
  const bytes = fs.readFileSync(copy);
  fs.rmSync(copy);
  return bytes;
}

test('bad files change nothing and a good one is restored', async (t) => {
  const app = await startApp({ setup: false });
  t.after(() => app.close());
  const { file, bytes } = await makeBackup(app);
  const before = leftovers();
  const bad = {
    text: Buffer.from('not a database'),
    truncated: bytes.subarray(0, 4096),
    noMeta: altered(file, 'DROP TABLE _flo_meta'),
    otherApp: altered(file, 'ALTER TABLE products DROP COLUMN service_duration_minutes'),
    trigger: altered(file, 'CREATE TRIGGER t AFTER INSERT ON users BEGIN DELETE FROM users; END'),
    newer: altered(file, "UPDATE _flo_meta SET value = '99' WHERE key = 'schema_version'"),
    ownerless: altered(file, 'DELETE FROM users'),
  };
  for (const [name, content] of Object.entries(bad)) {
    assert.equal((await upload(app, content)).status, 400, name);
  }
  assert.equal((await upload(app, bytes, 'text/plain')).status, 400);
  assert.equal(app.db.getSettingValue('business_name'), 'Fresh');

  const tooLarge = await new Promise((resolve, reject) => {
    const req = http.request(`${app.base}/auth/setup/restore`, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': 600 * 1024 * 1024 },
    }, (res) => { resolve(res.statusCode); req.destroy(); });
    req.on('error', reject);
    req.write('x');
  });
  assert.equal(tooLarge, 413);

  // The file passes the checks but a migration fails on it: the current database stays.
  const broken = altered(file, `DROP TABLE appointment_services; DROP TABLE appointments; CREATE TABLE appointments (id TEXT);
    UPDATE settings SET value = '2' WHERE key = 'schema_version'; UPDATE _flo_meta SET value = '2' WHERE key = 'schema_version';`);
  assert.equal((await upload(app, broken)).status, 422);
  assert.equal(app.db.getSettingValue('business_name'), 'Fresh');
  assert.ok(!fs.existsSync(`${app.db.getDbPath()}.before-restore`));

  const restored = await upload(app, bytes);
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  assert.equal(app.db.getSettingValue('business_name'), 'Backed Up');
  // A restored database is not seeded.
  assert.equal(app.db.getDatabase().prepare('SELECT COUNT(*) AS n FROM products').get().n, 0);
  assert.equal((await app.call('POST', '/auth/login', { identifier: 'owner@example.com', password: 'owner-pass' })).status, 200);
  // The folders go right after the answer; Windows may need a few tries.
  for (let i = 0; i < 40 && leftovers().length > before.length; i++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(leftovers(), before);

  // Once a user exists, nothing more is accepted.
  assert.equal((await upload(app, bytes)).status, 409);
});

test('restore and recovery answer only this computer', async (t) => {
  const app = await startApp({ remoteAddress: '192.168.1.20' });
  t.after(() => app.close());
  app.db.getDatabase().exec('DELETE FROM users');
  assert.equal((await upload(app, Buffer.from('anything'))).status, 403);
  const recover = await app.call('POST', '/auth/recover-password', { identifier: 'owner@example.com', pin: '482915', password: 'new-pass' }, '');
  assert.equal(recover.status, 403);
});
