const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

const owner = {
  name: 'Asha', email: 'owner@example.com', phone: '98765 43210', password: 'owner-pass',
  business_name: 'Glow', country: 'IN', recovery_pin: '482915', terms_accepted: true,
};

const counts = (app) => Object.fromEntries(['categories', 'products', 'customers', 'appointments', 'users']
  .map((table) => [table, app.db.getDatabase().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n]));

/** Signup on an emptied database, so one server serves every choice. */
async function freshSignup(app, extra) {
  app.db.getDatabase().exec(`DELETE FROM appointment_services; DELETE FROM appointments; DELETE FROM customers;
    DELETE FROM products; DELETE FROM categories; DELETE FROM users;`);
  const res = await app.call('POST', '/auth/setup/initialize', { ...owner, ...extra }, '');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.access_token;
}

test('signup requires the terms and a recovery PIN, and records the acceptance', async (t) => {
  const app = await startApp({ setup: false });
  t.after(() => app.close());
  assert.deepEqual(counts(app), { categories: 0, products: 0, customers: 0, appointments: 0, users: 0 });
  const refused = [
    { terms_accepted: undefined }, { terms_accepted: false }, { terms_accepted: 'true' },
    { recovery_pin: undefined }, { recovery_pin: '12345' }, { recovery_pin: '111111' }, { recovery_pin: '654321' },
    { starting_data: 'everything' },
  ];
  for (const change of refused) {
    assert.equal((await app.call('POST', '/auth/setup/initialize', { ...owner, ...change })).status, 400, JSON.stringify(change));
  }
  assert.equal(counts(app).users, 0);
  const created = await app.call('POST', '/auth/setup/initialize', owner);
  assert.equal(created.status, 200);
  const row = app.db.getDatabase().prepare('SELECT * FROM users').get();
  assert.ok(Date.parse(row.terms_accepted_at));
  assert.match(row.terms_version, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(row.recovery_pin_hash, /^\$2/);
});

test('each choice of starting data', async (t) => {
  const app = await startApp({ setup: false });
  t.after(() => app.close());

  await freshSignup(app, { starting_data: 'empty' });
  assert.deepEqual(counts(app), { categories: 0, products: 0, customers: 0, appointments: 0, users: 1 });

  await freshSignup(app, {});
  assert.deepEqual(counts(app), { categories: 5, products: 12, customers: 0, appointments: 0, users: 1 });

  const token = await freshSignup(app, { starting_data: 'demo' });
  assert.deepEqual(counts(app), { categories: 5, products: 12, customers: 4, appointments: 4, users: 3 });
  const staff = app.db.getDatabase().prepare("SELECT * FROM users WHERE role != 'owner'").all();
  assert.ok(staff.every((user) => !user.email && !user.phone && !user.pin && user.name.startsWith('Demo')));
  assert.equal((await app.call('GET', '/appointments', undefined, token)).body.appointments.length, 3);

  // A restart adds nothing.
  app.db.getDatabase().exec('DELETE FROM appointment_services; DELETE FROM appointments; DELETE FROM products; DELETE FROM categories;');
  app.db.closeDatabase();
  app.db.initDatabase();
  assert.deepEqual([counts(app).categories, counts(app).products], [0, 0]);
});
