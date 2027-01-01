// Stock: docs/design/stock-reports-phones.md 1. Selling, refunds, changes by hand and the product form.
require('./helpers/midday.cjs');
const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { ok, stockHelpers } = require('./helpers/stock.cjs');

let app, sql, quantityOf, movesOf, balanced, product, owner;
const tokens = {};
before(async () => {
  app = await startApp();
  ({ sql, quantityOf, movesOf, balanced, product } = stockHelpers(app));
  owner = sql("SELECT id FROM users WHERE role = 'owner'").get().id;
  for (const role of ['manager', 'cashier', 'stylist', 'assistant', 'accountant']) {
    ok(await app.call('POST', '/staff', { name: role, email: `${role}@example.com`, password: 'some-pass', role }));
    tokens[role] = ok(await app.call('POST', '/auth/login', { email: `${role}@example.com`, password: 'some-pass' }, '')).access_token;
  }
  tokens.owner = app.token;
});
after(() => app.close());
afterEach(() => balanced());

const order = (item, quantity) => app.call('POST', '/orders', { items: [{ product_id: item.id, quantity }] });
const reasons = (item) => movesOf(item.id).map((row) => [row.reason, row.quantity]);
const adjust = (item, body, as) => app.call('POST', '/stock/adjust', { product_id: item.id, ...body }, as);
const stockItem = async (item) => ok(await app.call('GET', '/stock')).products.find((row) => row.id === item.id);

test('a product made with a quantity opens its history; an untracked one has none', async () => {
  const tracked = await product({ stock_quantity: 4 });
  const untracked = await product({ track_inventory: false, stock_quantity: 4 });
  assert.deepEqual(reasons(tracked), [['opening', 4]]);
  assert.equal(movesOf(tracked.id)[0].created_by, owner);
  assert.equal(tracked.stock_quantity, 4);
  assert.deepEqual([untracked.stock_quantity, movesOf(untracked.id).length], [0, 0]);
  assert.equal((await app.call('POST', '/products', { name: 'Bad', price: 1, track_inventory: true, stock_quantity: -1 })).status, 400);
  ok(await order(untracked, 3));
  assert.equal(movesOf(untracked.id).length, 0);
});

test('sale, cancelled line, restored line and cancelled ticket each say which ticket and who', async () => {
  const item = await product();
  const ticket = ok(await order(item, 3)).order;
  const line = sql('SELECT id FROM order_items WHERE order_id = ?').get(ticket.id).id;
  ok(await app.call('PATCH', `/orders/${ticket.id}/items/${line}/cancel`));
  ok(await app.call('PATCH', `/orders/${ticket.id}/items/${line}/restore`));
  ok(await app.call('PATCH', `/orders/${ticket.id}/status`, { status: 'cancelled', reason: 'left' }));
  assert.deepEqual(reasons(item), [['opening', 10], ['sale', -3], ['sale_undone', 3], ['sale', -3], ['sale_undone', 3]]);
  for (const row of movesOf(item.id).slice(1)) assert.deepEqual([row.order_id, row.created_by], [ticket.id, owner]);
  assert.equal(quantityOf(item.id), 10);

  const { moves, more } = ok(await app.call('GET', `/stock/moves?product_id=${item.id}&reason=sale`));
  assert.equal(more, false);
  assert.deepEqual(moves.map((move) => [move.order_number, move.product_name, move.balance]),
    [[ticket.order_number, item.name, 7], [ticket.order_number, item.name, 7]]);
  assert.ok(moves[0].id > moves[1].id);
  // The file has every row, also those the list leaves out.
  const insert = sql("INSERT INTO stock_moves (product_id, quantity, balance, reason, business_date, at) VALUES (?, 1, 1, 'adjust', '2020-01-01', '2020-01-01 10:00:00')");
  const added = app.db.getDatabase().transaction(() => Array.from({ length: 5001 }, () => insert.run(item.id).lastInsertRowid))();
  const old = `/stock/moves?product_id=${item.id}&reason=adjust`;
  const list = ok(await app.call('GET', old));
  const file = ok(await app.call('GET', `${old}&all=1`));
  sql(`DELETE FROM stock_moves WHERE id >= ${added[0]}`).run();
  assert.deepEqual([list.moves.length, list.more, file.moves.length, file.more], [5000, true, 5001, false]);
  const day = moves[0].business_date;
  assert.equal(ok(await app.call('GET', `/stock/moves?product_id=${item.id}&from=${day}&to=${day}`)).moves.length, 5);
  assert.equal(ok(await app.call('GET', `/stock/moves?product_id=${item.id}&to=2000-01-01`)).moves.length, 0);
  assert.equal((await app.call('GET', '/stock/moves?reason=lost')).status, 400);
  assert.equal((await app.call('GET', '/stock/moves?from=yesterday')).status, 400);
});

test('more than there is cannot be sold, and no row is left behind', async () => {
  const item = await product({ stock_quantity: 2 });
  const before = sql('SELECT COUNT(*) AS n FROM stock_moves').get().n;
  assert.ok((await order(item, 3)).status >= 400);
  const twice = await app.call('POST', '/orders', { items: [{ product_id: item.id, quantity: 2 }, { product_id: item.id, quantity: 1 }] });
  assert.ok(twice.status >= 400);
  assert.equal(sql('SELECT COUNT(*) AS n FROM stock_moves').get().n, before);
  assert.equal(quantityOf(item.id), 2);
});

test('a refund puts back only with "Back to stock"', async () => {
  const item = await product();
  const ticket = ok(await order(item, 3)).order;
  const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: ticket.id }));
  ok(await app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash' }));
  const refund = async (restock) => {
    const left = ok(await app.call('GET', `/refunds/refundable/${bill.id}`));
    const amount = Math.round((left.lines[0].net / 3) * 100) / 100;
    return ok(await app.call('POST', '/refunds', {
      bill_id: bill.id, client_request_id: crypto.randomUUID(), reason: 'not_satisfied',
      lines: [{ order_item_id: left.lines[0].order_item_id, quantity: 1, amount, restock }], back: [{ method: 'cash', amount }],
    })).refund;
  };
  await refund(false);
  assert.equal(quantityOf(item.id), 7);
  const back = await refund(true);
  assert.equal(quantityOf(item.id), 8);
  const row = movesOf(item.id).at(-1);
  assert.deepEqual([row.reason, row.quantity, row.refund_id, row.order_id, row.created_by], ['refund', 1, back.id, ticket.id, owner]);
  assert.equal(ok(await app.call('GET', '/stock/moves?reason=refund')).moves[0].refund_number, back.number);
});

test('change stock: each reason, with decimals that leave no dust', async () => {
  const item = await product({ stock_quantity: 0, cost_price: 20 });
  assert.equal(ok(await adjust(item, { change: 0.1, reason: 'adjust' })).product.quantity, 0.1);
  assert.equal(ok(await adjust(item, { change: 0.2, reason: 'adjust' })).product.quantity, 0.3);
  const used = await adjust(item, { change: -0.1, reason: 'used', note: 'wash' });
  assert.equal(used.status, 201);
  assert.deepEqual([used.body.product.quantity, used.body.product.value], [0.2, 4]);
  assert.equal(ok(await adjust(item, { quantity: 0, reason: 'damaged' })).product.quantity, 0);
  assert.equal(ok(await adjust(item, { quantity: 6, reason: 'adjust' })).product.quantity, 6);
  assert.deepEqual(reasons(item), [['adjust', 0.1], ['adjust', 0.2], ['used', -0.1], ['damaged', -0.2], ['adjust', 6]]);
  assert.equal(movesOf(item.id)[2].note, 'wash');
  assert.deepEqual(sql("SELECT action FROM audit_log WHERE entity_id = ? AND action LIKE 'stock.%' ORDER BY rowid").all(item.id).map((row) => row.action),
    ['stock.adjusted', 'stock.adjusted', 'stock.used', 'stock.damaged', 'stock.adjusted']);

  const short = await adjust(item, { change: -7, reason: 'used' });
  assert.deepEqual([short.status, short.body.code], [409, 'not_enough']);
  for (const body of [
    { change: 1, reason: 'used' }, { quantity: 9, reason: 'damaged' }, { quantity: 6, reason: 'adjust' }, { change: 0, reason: 'adjust' },
    { change: 1, quantity: 1, reason: 'adjust' }, { reason: 'adjust' }, { change: '1', reason: 'adjust' }, { quantity: -1, reason: 'adjust' },
    { change: 1, reason: 'sale' }, { change: 1e12, reason: 'adjust' }, { change: 1, reason: 'adjust', note: 'x'.repeat(501) },
  ]) assert.equal((await adjust(item, body)).status, 400, JSON.stringify(body));
  const service = await product({ kind: 'service' });
  const untracked = await product({ track_inventory: false });
  assert.equal((await adjust(service, { change: 1, reason: 'adjust' })).status, 404);
  assert.equal((await adjust(untracked, { change: 1, reason: 'adjust' })).status, 404);
  assert.equal(quantityOf(item.id), 6);
});

test('the list has tracked products only, what is low and what it is worth', async () => {
  const low = await product({ stock_quantity: 1, low_stock_threshold: 2, cost_price: 10 });
  const gone = await product({ stock_quantity: 5 });
  ok(await app.call('DELETE', `/products/${gone.id}`));
  const { products, low: count, value } = ok(await app.call('GET', '/stock'));
  assert.ok(!products.some((row) => row.id === gone.id));
  assert.deepEqual(await stockItem(low), {
    id: low.id, name: low.name, sku: null, category_id: null, category_name: null, is_active: true, quantity: 1,
    low_stock_threshold: 2, low: true, cost: 10, value: 10,
  });
  assert.equal(count, products.filter((row) => row.low).length);
  assert.equal(value, Math.round(products.reduce((sum, row) => sum + row.value, 0) * 100) / 100);
  assert.equal(movesOf(gone.id).length, 1);
});

test('the product form does not change the quantity of a tracked product', async () => {
  const item = await product({ stock_quantity: 10 });
  ok(await order(item, 2));
  // The form was opened before the sale.
  const form = { name: item.name, price: 100, track_inventory: true, stock_quantity: 10 };
  assert.equal(ok(await app.call('PUT', `/products/${item.id}`, form)).product.stock_quantity, 8);
  assert.equal(movesOf(item.id).length, 2);

  // Tracking off, as the screen sends it, then on with another quantity.
  assert.equal(ok(await app.call('PUT', `/products/${item.id}`, { track_inventory: false, stock_quantity: 99 })).product.track_inventory, 0);
  assert.equal(quantityOf(item.id), 8);
  ok(await order(item, 20));
  assert.equal(quantityOf(item.id), 8);
  assert.equal((await app.call('PUT', `/products/${item.id}`, { track_inventory: true, stock_quantity: -2 })).status, 400);
  assert.equal(ok(await app.call('PUT', `/products/${item.id}`, { track_inventory: true, stock_quantity: 3 })).product.stock_quantity, 3);
  assert.deepEqual(reasons(item).at(-1), ['opening', -5]);
  assert.equal((await app.call('POST', `/products/${item.id}/stock`, { action: 'set', quantity: 1 })).status, 404);
});

test('each role sees and changes stock as the table says', async () => {
  const item = await product();
  for (const [role, sees, changes] of [
    ['owner', true, true], ['manager', true, true], ['accountant', true, false],
    ['cashier', false, false], ['stylist', false, false], ['assistant', false, false],
  ]) {
    for (const path of ['/stock', '/stock/moves', '/stock/suppliers', '/stock/purchases', '/stock/counts']) {
      assert.equal((await app.call('GET', path, undefined, tokens[role])).status, sees ? 200 : 403, `${role} ${path}`);
    }
    assert.equal((await adjust(item, { change: 1, reason: 'adjust' }, tokens[role])).status, changes ? 201 : 403, role);
    assert.equal((await app.call('POST', '/stock/suppliers', { name: role }, tokens[role])).status, changes ? 201 : 403, role);
  }
});

test('someone who made stock rows has history', async () => {
  const added = ok(await app.call('POST', '/staff', { name: 'Temp', email: 'temp@example.com', password: 'some-pass', role: 'manager' }));
  const token = ok(await app.call('POST', '/auth/login', { email: 'temp@example.com', password: 'some-pass' }, '')).access_token;
  ok(await adjust(await product(), { change: 1, reason: 'adjust' }, token));
  const id = added.staff?.id ?? added.user?.id ?? sql("SELECT id FROM users WHERE email = 'temp@example.com'").get().id;
  const res = await app.call('DELETE', `/staff/${id}`);
  assert.deepEqual([res.status, res.body.code], [409, 'history']);
});
