const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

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

  ok(await app.call('POST', '/db/import', { data: empty, overwrite: true }));
  assert.deepEqual([count('orders'), count('bills')], [0, 0]);
  await app.close();
});
