// Stock at the upgrade from schema 11, and in exported and imported data.
require('./helpers/midday.cjs');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { ok, stockHelpers } = require('./helpers/stock.cjs');

const TABLES = ['stock_moves', 'stock_count_lines', 'stock_counts', 'stock_purchase_lines', 'stock_purchases', 'suppliers'];
let app, sql, quantityOf, movesOf, balanced, product;
before(async () => {
  app = await startApp();
  ({ sql, quantityOf, movesOf, balanced, product } = stockHelpers(app));
});
after(() => app.close());

const rows = () => TABLES.map((table) => sql(`SELECT * FROM ${table} ORDER BY rowid`).all());
const opening = () => sql('SELECT product_id, quantity, balance, reason FROM stock_moves ORDER BY product_id').all();

test('the upgrade writes an opening row for every product with a quantity', async () => {
  const [tracked, untracked, empty, dusty] = [await product(), await product(), await product({ stock_quantity: 0 }), await product()];
  ok(await app.call('POST', '/orders', { items: [{ product_id: tracked.id, quantity: 4 }] }));
  const database = app.db.getDatabase();
  for (const table of TABLES) database.exec(`DROP TABLE ${table}`);
  database.exec("UPDATE settings SET value = '11' WHERE key = 'schema_version'");
  sql('UPDATE products SET track_inventory = 0, stock_quantity = 2.5 WHERE id = ?').run(untracked.id);
  sql('UPDATE products SET stock_quantity = 0.1 + 0.2 WHERE id = ?').run(dusty.id);

  app.db.closeDatabase();
  app.db.initDatabase();

  assert.equal(app.db.getSettingValue('schema_version'), String(app.db.SCHEMA_VERSION));
  const expected = [[tracked, 6], [untracked, 2.5], [dusty, 0.3]]
    .map(([item, quantity]) => ({ product_id: item.id, quantity, balance: quantity, reason: 'opening' }))
    .sort((a, b) => a.product_id.localeCompare(b.product_id));
  assert.deepEqual(opening(), expected);
  assert.equal(movesOf(empty.id).length, 0);
  assert.equal(quantityOf(dusty.id), 0.3);
  balanced();
});

test('an export carries stock there and back; an older file gets its opening rows again', async () => {
  const item = await product();
  const { supplier } = ok(await app.call('POST', '/stock/suppliers', { name: 'Lotus' }));
  ok(await app.call('POST', '/stock/purchases', {
    client_request_id: 'one', date: '2020-05-01', supplier_id: supplier.id, lines: [{ product_id: item.id, quantity: 2, unit_cost: 5 }],
  }));
  const { count } = ok(await app.call('POST', '/stock/counts', {}));
  ok(await app.call('PUT', `/stock/counts/${count.id}/lines/${item.id}`, { counted: 11, seen: null }));
  ok(await app.call('POST', `/stock/counts/${count.id}/finish`));

  const data = ok(await app.call('GET', '/db/export'));
  const before = rows();
  assert.ok(before.every((table) => table.length));
  ok(await app.call('POST', '/stock/adjust', { product_id: item.id, change: 5, reason: 'adjust' }));
  ok(await app.call('POST', '/db/import', { data, overwrite: true }));
  assert.deepEqual(rows(), before);
  assert.equal(quantityOf(item.id), 11);
  balanced();

  const older = structuredClone(data);
  older.schema_version = '11';
  for (const table of TABLES) delete older.data[table];
  ok(await app.call('POST', '/db/import', { data: older, overwrite: true }));
  const [moves, ...others] = rows();
  assert.ok(others.every((table) => !table.length));
  assert.ok(moves.length && moves.every((row) => row.reason === 'opening'));
  assert.equal(movesOf(item.id)[0].quantity, 11);
  assert.deepEqual(app.db.getDatabase().pragma('foreign_key_check'), []);
  balanced();
});
