const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const db = require('../dist/main/db');
const { getJWTSecret } = require('../dist/main/security/jwt-secret');

test('a v1 backup is restored and migrated forward with its data', async () => {
  db.initDatabase();
  const file = path.join(path.dirname(db.getDbPath()), 'v1.db');
  await db.createBackup(file);

  // Turn the copy into a v1 database: v1 columns and settings only.
  const old = new Database(file);
  old.exec(`DROP INDEX idx_users_phone; DROP TABLE tax_packs; DROP TABLE support_ticket_outbox;
    ALTER TABLE users DROP COLUMN phone; ALTER TABLE users DROP COLUMN phone_country_code; ALTER TABLE users DROP COLUMN tokens_valid_after;
    DELETE FROM settings WHERE key IN ('language', 'business_address', 'business_phone', 'theme_accent');
    UPDATE settings SET value = '1' WHERE key = 'schema_version';
    UPDATE settings SET value = '12 High Street' WHERE key = 'address';
    INSERT INTO users (id, name, email, password, role, pin) VALUES ('u1', 'Old Owner', 'old@example.com', 'hash', 'owner', '1234');
    INSERT INTO customers (id, name, phone) VALUES ('c1', 'Kept Customer', '98765');
    INSERT OR REPLACE INTO settings (key, value) VALUES ('jwt_secret', 'secret-from-backup');
    UPDATE _flo_meta SET value = '1' WHERE key = 'schema_version';`);
  old.close();

  assert.notEqual(getJWTSecret(), 'secret-from-backup');
  const result = db.restoreBackup(file);
  assert.equal(result.success, true, result.error);
  assert.equal(getJWTSecret(), 'secret-from-backup');
  const live = db.getDatabase();
  assert.equal(db.getSettingValue('schema_version'), String(db.SCHEMA_VERSION));
  assert.equal(live.prepare("SELECT name FROM customers WHERE id = 'c1'").get().name, 'Kept Customer');
  const user = live.prepare("SELECT * FROM users WHERE id = 'u1'").get();
  assert.equal(user.phone, null);
  assert.match(user.pin, /^\$2/);
  assert.equal(db.getSettingValue('business_address'), '12 High Street');
  assert.equal(live.prepare('SELECT COUNT(*) AS n FROM support_ticket_outbox').get().n, 0);

  // A backup from a newer version imports the tables both versions share.
  const newer = new Database(file);
  newer.exec("UPDATE _flo_meta SET value = '99' WHERE key = 'schema_version'; UPDATE customers SET name = 'From Newer'");
  newer.close();
  const partial = db.restoreBackup(file);
  assert.equal(partial.mode, 'data_only');
  assert.equal(partial.success, true, partial.error);
  assert.equal(live.open, true);
  assert.equal(live.prepare("SELECT name FROM customers WHERE id = 'c1'").get().name, 'From Newer');
  db.closeDatabase();
  fs.rmSync(file);
});

test('a v2 database gets the appointment book and keeps its tickets', () => {
  db.initDatabase();
  let live = db.getDatabase();
  live.exec(`DROP TABLE appointment_services; DROP TABLE appointments;
    INSERT INTO orders (order_number, total) VALUES ('T-1', 42);
    INSERT OR REPLACE INTO settings (key, value) VALUES ('theme_accent', 'rose');
    UPDATE settings SET value = '2' WHERE key = 'schema_version';`);
  db.closeDatabase();

  for (let start = 0; start < 2; start += 1) {
    db.initDatabase();
    live = db.getDatabase();
    assert.equal(db.getSettingValue('schema_version'), String(db.SCHEMA_VERSION));
    assert.equal(db.getSettingValue('theme_accent'), 'forest');
    assert.equal(live.prepare("SELECT total FROM orders WHERE order_number = 'T-1'").get().total, 42);
    assert.equal(live.prepare('SELECT COUNT(*) AS n FROM appointments').get().n, 0);
    assert.equal(live.prepare('SELECT COUNT(*) AS n FROM appointment_services').get().n, 0);
    assert.deepEqual(live.pragma('foreign_key_check'), []);
    if (start === 0) db.closeDatabase();
  }
  db.closeDatabase();
});

test('a v4 database gets the recovery and terms columns', () => {
  db.initDatabase();
  let live = db.getDatabase();
  const toV4 = () => live.exec(`ALTER TABLE users DROP COLUMN recovery_pin_hash; ALTER TABLE users DROP COLUMN terms_accepted_at;
    ALTER TABLE users DROP COLUMN terms_version; UPDATE settings SET value = '4' WHERE key = 'schema_version';`);
  // As an older version left a database nobody had signed up on.
  const addSeed = () => live.exec(`INSERT OR IGNORE INTO categories (id, name) VALUES ('cat-1', 'Hair');
    INSERT OR IGNORE INTO products (id, category_id, name) VALUES ('prod-1', 'cat-1', 'Haircut');`);
  const count = (table) => live.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  const restart = () => { db.closeDatabase(); db.initDatabase(); live = db.getDatabase(); };
  // The earlier tests left their users behind.
  live.exec('DELETE FROM users; DELETE FROM products; DELETE FROM categories;');

  addSeed();
  toV4();
  restart();
  assert.deepEqual([count('products'), count('categories')], [0, 0]);

  addSeed();
  live.exec("INSERT INTO users (id, name, email, password, role) VALUES ('u4', 'Owner', 'v4@example.com', 'hash', 'owner')");
  toV4();
  restart();
  assert.equal(db.getSettingValue('schema_version'), String(db.SCHEMA_VERSION));
  assert.deepEqual([count('products'), count('categories')], [1, 1]);
  const owner = live.prepare("SELECT * FROM users WHERE id = 'u4'").get();
  assert.deepEqual([owner.recovery_pin_hash, owner.terms_accepted_at, owner.terms_version], [null, null, null]);
  db.closeDatabase();
});
