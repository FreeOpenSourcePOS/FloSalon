const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { seedV10, rowsOfV10 } = require('./helpers/v9.cjs');

test('client records and prepaid rows travel in a new file, and an older file empties them', async () => {
  const app = await startApp();
  const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
  const sql = () => app.db.getDatabase();
  const older = ok(await app.call('GET', '/db/export'));
  older.schema_version = '9';
  for (const table of Object.keys(older.data)) {
    if (/^(client_health|patch_tests|colour_formulas|prepaid)/.test(table)) delete older.data[table];
  }
  seedV10(sql());
  const data = ok(await app.call('GET', '/db/export'));
  const rows = rowsOfV10(sql());
  assert.ok(rows.every((table) => table.length === 1));

  ok(await app.call('POST', '/db/import', { data, overwrite: true }));
  assert.deepEqual(rowsOfV10(sql()), rows);
  // Someone with a formula has history.
  const staff = sql().prepare('SELECT staff_id FROM colour_formulas').get().staff_id;
  assert.equal((await app.call('DELETE', `/staff/${staff}`)).status >= 400, true);

  ok(await app.call('POST', '/db/import', { data: older, overwrite: true }));
  assert.ok(rowsOfV10(sql()).every((table) => table.length === 0));
  assert.deepEqual(sql().pragma('foreign_key_check'), []);
  await app.close();
});

test('an export can be imported again, and a broken one changes nothing', async () => {
  const app = await startApp();
  const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
  const count = (table) => app.db.getDatabase().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  const sell = async () => {
    const { order } = ok(await app.call('POST', '/orders', { items: [{ product_id: 'prod-1' }] }));
    ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
  };
  const empty = ok(await app.call('GET', '/db/export'));
  await sell();
  const data = ok(await app.call('GET', '/db/export'));
  await sell();
  ok(await app.call('POST', '/db/import', { data, overwrite: true }));
  assert.deepEqual([count('orders'), count('bills'), count('order_items')], [1, 1, 1]);

  const broken = structuredClone(data);
  broken.data.orders = [];
  assert.equal((await app.call('POST', '/db/import', { data: broken, overwrite: true })).status, 500);
  assert.deepEqual([count('orders'), count('bills')], [1, 1]);
  assert.equal(app.db.getDatabase().inTransaction, false);

  for (const users of [[], data.data.users.map((user) => ({ ...user, is_active: 0 }))]) {
    const ownerless = structuredClone(data);
    ownerless.data.users = users;
    assert.equal((await app.call('POST', '/db/import', { data: ownerless, overwrite: true })).status, 400);
    assert.equal(ok(await app.call('GET', '/auth/me')).user.role, 'owner');
  }

  app.db.upsertSettings({ business_phone: '+911', only_here: 'x' });
  const secret = app.db.getSettingValue('jwt_secret');
  ok(await app.call('POST', '/db/import', { data: empty, overwrite: true }));
  assert.deepEqual([count('orders'), count('bills')], [0, 0]);
  assert.ok(!app.db.getSettingValue('only_here'));
  assert.equal(app.db.getSettingValue('jwt_secret'), secret);
  assert.equal(app.db.getSettingValue('business_name'), 'Test Salon');
  await app.close();
});
