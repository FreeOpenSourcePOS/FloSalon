// Suppliers, purchases and counts: docs/design/stock-reports-phones.md 1.
require('./helpers/midday.cjs');
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { ok, stockHelpers } = require('./helpers/stock.cjs');

let app, sql, quantityOf, movesOf, balanced, product;
before(async () => {
  app = await startApp();
  ({ sql, quantityOf, movesOf, balanced, product } = stockHelpers(app));
});
after(() => app.close());
afterEach(() => balanced());

const order = (item, quantity) => app.call('POST', '/orders', { items: [{ product_id: item.id, quantity }] });
const costOf = (id) => sql('SELECT cost FROM products WHERE id = ?').get(id).cost;
const receive = (lines, extra = {}) => app.call('POST', '/stock/purchases', {
  client_request_id: crypto.randomUUID(), date: '2020-05-01', lines, ...extra,
});
const line = (item, quantity, unit_cost) => ({ product_id: item.id, quantity, unit_cost });
const undo = (id) => app.call('POST', `/stock/purchases/${id}/undo`);

test('suppliers are added, changed and hidden, never deleted', async () => {
  const { supplier } = ok(await app.call('POST', '/stock/suppliers', { name: ' Lotus ', phone: '98111 22333' }));
  assert.deepEqual([supplier.name, supplier.phone, supplier.is_active], ['Lotus', '98111 22333', true]);
  const changed = ok(await app.call('PUT', `/stock/suppliers/${supplier.id}`, { is_active: false })).supplier;
  assert.deepEqual([changed.name, changed.phone, changed.is_active], ['Lotus', '98111 22333', false]);
  assert.equal(ok(await app.call('GET', '/stock/suppliers')).suppliers.length, 1);
  assert.equal((await app.call('POST', '/stock/suppliers', { name: '  ' })).status, 400);
  assert.equal((await app.call('PUT', `/stock/suppliers/${supplier.id}`, { is_active: 'no' })).status, 400);
  assert.equal((await app.call('PUT', '/stock/suppliers/nobody', { name: 'X' })).status, 404);
  assert.equal((await app.call('DELETE', `/stock/suppliers/${supplier.id}`)).status, 404);
  const item = await product();
  assert.equal((await receive([line(item, 1, 1)], { supplier_id: supplier.id })).status, 409);
});

test('a purchase adds the stock and sets the cost; the same request again answers with it', async () => {
  const supplier = ok(await app.call('POST', '/stock/suppliers', { name: 'Rose' })).supplier;
  const [shampoo, oil] = [await product({ stock_quantity: 0 }), await product({ stock_quantity: 2, cost_price: 5 })];
  const body = { client_request_id: 'first', date: '2020-05-01', supplier_id: supplier.id, invoice_number: 'A-1', lines: [line(shampoo, 0.1, 10.005), line(oil, 3, 12.5)] };
  const saved = await app.call('POST', '/stock/purchases', body);
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const { purchase } = saved.body;
  assert.match(purchase.number, /^PUR-\d{6}-0001$/);
  assert.deepEqual([purchase.total, purchase.status, purchase.supplier_name, purchase.line_count], [38.5, 'received', 'Rose', 2]);
  assert.deepEqual(purchase.lines.map((row) => [row.quantity, row.unit_cost, row.amount]), [[0.1, 10.01, 1], [3, 12.5, 37.5]]);
  assert.deepEqual([quantityOf(shampoo.id), quantityOf(oil.id), costOf(oil.id)], [0.1, 5, 12.5]);
  assert.deepEqual(movesOf(oil.id).at(-1).purchase_id, purchase.id);

  assert.equal(ok(await app.call('POST', '/stock/purchases', body)).purchase.id, purchase.id);
  assert.equal(quantityOf(oil.id), 5);
  assert.match(ok(await receive([line(oil, 1, 12.5)])).purchase.number, /-0002$/);

  const listed = ok(await app.call('GET', `/stock/purchases?supplier_id=${supplier.id}&from=2020-05-01&to=2020-05-01`)).purchases;
  assert.deepEqual(listed.map((row) => row.id), [purchase.id]);
  assert.equal(ok(await app.call('GET', '/stock/purchases?to=2020-04-30')).purchases.length, 0);
  assert.equal(ok(await app.call('GET', `/stock/purchases/${purchase.id}`)).purchase.lines.length, 2);
  assert.equal((await app.call('GET', '/stock/purchases/nothing')).status, 404);
});

test('a purchase that is not right changes nothing', async () => {
  const item = await product();
  const service = await product({ kind: 'service' });
  const count = () => sql('SELECT COUNT(*) AS n FROM stock_purchases').get().n;
  const before = count();
  for (const [lines, extra] of [
    [[], {}], [[line(item, 0, 1)], {}], [[line(item, 0.0001, 1)], {}], [[line(item, 1, -1)], {}], [[line(item, -1, 1)], {}],
    [[line(item, 1, 1)], { date: '2999-01-01' }], [[line(item, 1, 1)], { date: '2020-02-30' }], [[line(item, 1, 1)], { client_request_id: '' }],
    [[line(item, 1, 1), line(service, 1, 1)], {}], [[line(item, 1, 1)], { supplier_id: 'nobody' }], [Array(201).fill(line(item, 1, 1)), {}],
  ]) assert.ok((await receive(lines, extra)).status >= 400, JSON.stringify([lines[0], extra]));
  assert.deepEqual([count(), quantityOf(item.id), movesOf(item.id).length], [before, 10, 1]);
});

test('a purchase can be undone while that much is left; the cost stays', async () => {
  const [a, b] = [await product({ stock_quantity: 0 }), await product({ stock_quantity: 0 })];
  const { purchase } = ok(await receive([line(a, 2, 3), line(b, 5, 4)]));
  ok(await order(b, 1));
  const refused = await undo(purchase.id);
  assert.deepEqual([refused.status, refused.body.code, refused.body.products], [409, 'not_enough', [{ id: b.id, name: b.name }]]);
  assert.deepEqual([quantityOf(a.id), quantityOf(b.id), movesOf(a.id).length], [2, 4, 1]);
  ok(await app.call('POST', '/stock/adjust', { product_id: b.id, change: 1, reason: 'adjust' }));

  const undone = ok(await undo(purchase.id)).purchase;
  assert.deepEqual([undone.status, !!undone.undone_at, !!undone.undone_by_name], ['undone', true, true]);
  assert.deepEqual([quantityOf(a.id), quantityOf(b.id), costOf(a.id)], [0, 0, 3]);
  assert.equal(movesOf(a.id).at(-1).reason, 'purchase_undone');
  assert.equal((await undo(purchase.id)).status, 409);
  const entry = sql("SELECT * FROM audit_log WHERE action = 'stock.purchase_undone'").get();
  assert.deepEqual([entry.entity_id, entry.amount], [purchase.id, 26]);
  assert.equal(ok(await app.call('GET', '/audit?action=stock.purchase_undone')).entries[0].subject, purchase.number);
});

const start = async (body = {}) => ok(await app.call('POST', '/stock/counts', body)).count;
/** Counts as someone who sees the newest number, or the one of `seen`. */
const counted = async (count, item, value, seen) => {
  if (seen === undefined) seen = (await lineOf(count, item))?.counted_at ?? null;
  return app.call('PUT', `/stock/counts/${count.id}/lines/${item.id}`, { counted: value, seen });
};
const finish = (count) => app.call('POST', `/stock/counts/${count.id}/finish`);
const cancel = (count) => app.call('POST', `/stock/counts/${count.id}/cancel`);
const lineOf = async (count, item) =>
  ok(await app.call('GET', `/stock/counts/${count.id}`)).count.lines.find((row) => row.product_id === item.id);

test('a count applies the difference, so a sale in between is kept', async () => {
  const item = await product({ cost_price: 10 });
  const other = await product();
  const count = await start({ note: 'Month end' });
  assert.equal(sql('SELECT COUNT(*) AS n FROM stock_count_lines').get().n, 0);
  assert.equal(count.lines.find((row) => row.product_id === item.id).counted, null);
  const { line: saved } = ok(await counted(count, item, 8));
  assert.deepEqual([saved.expected, saved.counted, saved.difference, saved.value], [10, 8, -2, -20]);
  ok(await order(item, 3));
  const open = ok(await app.call('GET', `/stock/counts/${count.id}`)).count;
  assert.deepEqual([open.counted, open.value], [1, -20]);
  assert.equal(open.lines.find((row) => row.product_id === item.id).quantity, 7);

  const done = ok(await finish(count)).count;
  assert.deepEqual([done.status, done.value, done.lines.length, !!done.finished_at], ['finished', -20, 1, true]);
  assert.deepEqual([quantityOf(item.id), quantityOf(other.id)], [5, 10]);
  assert.deepEqual([movesOf(item.id).at(-1).reason, movesOf(item.id).at(-1).count_id], ['count', count.id]);
  assert.equal(sql("SELECT amount FROM audit_log WHERE action = 'stock.counted' AND entity_id = ?").get(count.id).amount, -20);
  assert.equal((await finish(count)).status, 409);
  assert.equal((await counted(count, item, 1)).status, 409);
  assert.equal((await cancel(count)).status, 409);
});

test('a number typed without having seen a newer one is refused, and so is taking that one back', async () => {
  const item = await product();
  const count = await start();
  const { line: first } = ok(await counted(count, item, 12, null));
  ok(await order(item, 1));
  for (const value of [12, null]) {
    const late = await counted(count, item, value, null);
    assert.deepEqual([late.status, late.body.code], [409, 'count_changed']);
  }
  assert.equal((await app.call('PUT', `/stock/counts/${count.id}/lines/${item.id}`, { counted: 12 })).status, 400);
  assert.deepEqual([(await lineOf(count, item)).expected, (await lineOf(count, item)).counted], [10, 12]);
  ok(await finish(count));
  assert.equal(quantityOf(item.id), 11);
  assert.ok(first.counted_at);
});

test('one open count at a time; a count can be taken back, done again and cancelled', async () => {
  const item = await product();
  const count = await start();
  const second = await app.call('POST', '/stock/counts', {});
  assert.deepEqual([second.status, second.body.code, second.body.count_id], [409, 'count_open', count.id]);
  ok(await counted(count, item, 4));
  ok(await order(item, 1));
  // Counted again: what is expected is of now.
  assert.equal(ok(await counted(count, item, 9)).line.difference, 0);
  assert.equal(ok(await counted(count, item, null)).line.counted, null);
  assert.equal((await lineOf(count, item)).expected, null);
  for (const value of [-1, '3', undefined]) assert.equal((await counted(count, item, value)).status, 400, String(value));
  assert.equal((await counted(count, { id: 'prod-1' }, 1)).status, 404);
  ok(await counted(count, item, 0));
  assert.equal(ok(await cancel(count)).count.status, 'cancelled');
  assert.equal(quantityOf(item.id), 9);
  assert.equal(ok(await app.call('GET', '/stock/counts')).counts[0].id, count.id);
});

test('a difference that would leave less than nothing asks to count again', async () => {
  const [item, other] = [await product({ stock_quantity: 5 }), await product({ stock_quantity: 5 })];
  const count = await start();
  ok(await counted(count, item, 1));
  ok(await counted(count, other, 6));
  ok(await order(item, 3));
  const refused = await finish(count);
  assert.deepEqual([refused.status, refused.body.code, refused.body.products], [409, 'recount', [{ id: item.id, name: item.name }]]);
  assert.deepEqual([quantityOf(item.id), quantityOf(other.id)], [2, 5]);
  ok(await counted(count, item, 1));
  ok(await finish(count));
  assert.deepEqual([quantityOf(item.id), quantityOf(other.id)], [1, 6]);
});

test('a count of a category covers its subcategories', async () => {
  const category = async (name, parent_id) => ok(await app.call('POST', '/categories', { name, parent_id })).category.id;
  const hair = await category('Hair care');
  const colour = await category('Colour care', hair);
  const inside = await product({ category_id: colour });
  const own = await product({ category_id: hair });
  const outside = await product();
  assert.equal((await app.call('POST', '/stock/counts', { category_id: 'nothing' })).status, 404);
  const count = await start({ category_id: hair });
  assert.equal(count.category_name, 'Hair care');
  assert.deepEqual(count.lines.map((row) => row.product_id).sort(), [inside.id, own.id].sort());
  assert.equal((await counted(count, outside, 1)).status, 409);
  ok(await counted(count, inside, 9));
  ok(await app.call('PUT', `/products/${inside.id}`, { category_id: null }));
  assert.equal((await lineOf(count, inside)).counted, 9);
  ok(await finish(count));
  assert.equal(quantityOf(inside.id), 9);
});

for (const [currency, cost, rounded, total, value] of [['KWD', 1.2345, 1.235, 3.705, 16.055], ['JPY', 100.5, 101, 303, 1313]]) {
  test(`costs, totals and values have the decimals of ${currency}`, async () => {
    app.db.upsertSettings({ currency });
    try {
      const item = await product();
      const { purchase } = ok(await receive([line(item, 3, cost)]));
      assert.deepEqual([purchase.lines[0].unit_cost, purchase.lines[0].amount, purchase.total], [rounded, total, total]);
      assert.equal(ok(await app.call('GET', '/stock')).products.find((row) => row.id === item.id).value, value);
      const count = await start();
      assert.equal(ok(await counted(count, item, 12)).line.value, -rounded);
      assert.equal(ok(await finish(count)).count.value, -rounded);
    } finally {
      app.db.upsertSettings({ currency: 'INR' });
    }
  });
}
