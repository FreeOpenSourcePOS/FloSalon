// Service categories: names, switching off, deleting and moving what is in one.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app, asMina, mina;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const add = async (name, extra = {}) => ok(await app.call('POST', '/categories', { name, ...extra })).category;
const listed = async (query = '') => ok(await app.call('GET', `/categories${query}`)).categories;
const service = async (name, category_id) => ok(await app.call('POST', '/products', { name, price: 100, category_id })).product.id;
const categoryOf = (id) => sql('SELECT category_id AS id FROM products WHERE id = ?').get(id).id;

before(async () => {
  app = await startApp();
  ({ staff: { id: mina } } = ok(await app.call('POST', '/staff', { name: 'mina', email: 'mina@example.com', password: 'mina-pass', role: 'stylist' })));
  asMina = ok(await app.call('POST', '/auth/login', { email: 'mina@example.com', password: 'mina-pass' }, '')).access_token;
});
after(() => app.close());

test('a name is needed and is used once, whatever its case', async () => {
  const colour = await add('  Éclat colour ');
  assert.equal(colour.name, 'Éclat colour');
  for (const name of ['', '   ', 7]) assert.equal((await app.call('POST', '/categories', { name })).status, 400);
  assert.equal((await app.call('POST', '/categories', { name: 'éclat COLOUR' })).status, 409);
  const other = await add('Perms');
  assert.ok(other.sort_order > colour.sort_order);
  assert.equal((await app.call('PUT', `/categories/${other.id}`, { name: 'ÉCLAT colour' })).status, 409);
  assert.equal(ok(await app.call('PUT', `/categories/${colour.id}`, { name: 'Éclat Colour' })).category.name, 'Éclat Colour');
});

test('only catalogue managers change categories, and one can be switched off', async () => {
  const { id } = await add('Waxing');
  assert.equal((await app.call('POST', '/categories', { name: 'Threading' }, asMina)).status, 403);
  assert.equal((await app.call('DELETE', `/categories/${id}`, undefined, asMina)).status, 403);
  assert.equal(ok(await app.call('PUT', `/categories/${id}`, { is_active: false })).category.is_active, 0);
  assert.equal((await listed('?active=true')).some((row) => row.id === id), false);
  assert.equal((await listed()).some((row) => row.id === id), true);
});

test('a category in use is deleted only when what is in it moves', async () => {
  const from = (await add('Old colour')).id;
  const to = (await add('Hair colour')).id;
  const tint = await service('Tint', from);
  sql("INSERT INTO products (id, name, price, kind, sells, category_id) VALUES ('plan', 'Plan', 1, 'retail', 'package', ?)").run(from);
  sql('UPDATE staff SET category_ids = ? WHERE id = ?').run(JSON.stringify([from]), mina);
  const row = (await listed()).find((one) => one.id === from);
  assert.deepEqual([row.service_count, row.product_count], [1, 0]);

  const refused = await app.call('DELETE', `/categories/${from}`);
  assert.deepEqual([refused.status, refused.body.code], [409, 'in_use']);
  for (const bad of [from, 'nothing']) assert.equal((await app.call('DELETE', `/categories/${from}?move_to=${bad}`)).status, 400);
  ok(await app.call('DELETE', `/categories/${from}?move_to=${to}`));
  assert.equal(categoryOf(tint), to);
  assert.equal(sql('SELECT category_ids AS ids FROM staff WHERE id = ?').get(mina).ids, JSON.stringify([to]));
  assert.equal((await listed()).some((one) => one.id === from), false);

  // A hidden plan product is no service.
  const bare = (await add('Plans only')).id;
  sql("UPDATE products SET category_id = ? WHERE id = 'plan'").run(bare);
  ok(await app.call('DELETE', `/categories/${bare}`));
});

test('a service can change its category, or have none', async () => {
  const first = (await add('Nails')).id;
  const second = (await add('Feet')).id;
  const id = await service('Polish', first);
  ok(await app.call('PUT', `/products/${id}`, { category_id: second }));
  assert.equal(categoryOf(id), second);
  ok(await app.call('PUT', `/products/${id}`, { name: 'Polish and file' }));
  assert.equal(categoryOf(id), second);
  ok(await app.call('PUT', `/products/${id}`, { category_id: null }));
  assert.equal(categoryOf(id), null);
});
