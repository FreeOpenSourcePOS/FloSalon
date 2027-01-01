const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app;
before(async () => { app = await startApp(); });
after(() => app.close());

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const product = async (fields) => ok(await app.call('POST', '/products', { name: 'Item', price: 100, ...fields })).product;
const order = async (items, extra) => ok(await app.call('POST', '/orders', { items, ...extra })).order;
const preview = async (items, extra) => ok(await app.call('POST', '/tax/preview', { items, ...extra })).summary;
const billFor = async (id) => ok(await app.call('POST', '/bills/generate', { order_id: id })).bill;
const pay = (id, body) => app.call('POST', `/bills/${id}/payment`, body);
const useCurrency = (currency) => app.db.upsertSettings({ currency });

test('payments: cash returns change and records only the sale', async () => {
  const p = await product({ price: 350 });
  const bill = await billFor((await order([{ product_id: p.id, quantity: 1 }])).id);
  const paid = ok(await pay(bill.id, { method: 'cash', amount: 500 }));
  assert.equal(paid.change, 150);
  assert.equal(paid.bill.paid_amount, 350);
  assert.equal(paid.bill.balance, 0);
  assert.equal(paid.bill.payment_status, 'paid');
  const [entry] = JSON.parse(paid.bill.payment_details);
  assert.equal(entry.amount, 350);
  assert.ok(entry.timestamp && entry.method === 'cash');
});

test('payments: amounts are validated and other methods cannot overpay', async () => {
  const p = await product({ price: 100 });
  const bill = await billFor((await order([{ product_id: p.id }])).id);
  for (const amount of [0, -5, 'abc', 0.001, true, [50]]) assert.equal((await pay(bill.id, { method: 'cash', amount })).status, 400, String(amount));
  const over = await pay(bill.id, { method: 'card', amount: 101 });
  assert.equal(over.status, 400);
  assert.equal(over.body.balance, 100);
});

test('payments: a part-paid bill defaults to what is outstanding', async () => {
  const p = await product({ price: 100 });
  const bill = await billFor((await order([{ product_id: p.id }])).id);
  assert.equal(ok(await pay(bill.id, { method: 'card', amount: 40 })).bill.payment_status, 'partial');
  const done = ok(await pay(bill.id, { method: 'upi' })).bill;
  assert.equal(done.paid_amount, 100);
  assert.equal(done.payment_status, 'paid');
  assert.deepEqual(JSON.parse(done.payment_details).map((entry) => entry.amount), [40, 60]);
});

test('payments: a balance of one minor unit is still owed', async () => {
  for (const [currency, price, first] of [['KWD', 1.005, 1.0], ['USD', 10.01, 10]]) {
    useCurrency(currency);
    const p = await product({ price });
    const bill = await billFor((await order([{ product_id: p.id }])).id);
    const partial = ok(await pay(bill.id, { method: 'card', amount: first })).bill;
    assert.equal(partial.payment_status, 'partial', currency);
    assert.equal(ok(await pay(bill.id, { method: 'card' })).bill.payment_status, 'paid');
  }
  useCurrency('INR');
});

test('payments: a fully discounted bill can be closed', async () => {
  const p = await product({ price: 100 });
  const bill = await billFor((await order([{ product_id: p.id }])).id);
  ok(await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'percentage', value: 100 }));
  assert.equal(ok(await pay(bill.id, { method: 'cash' })).bill.payment_status, 'paid');
});

test('outside India without a pack: v1 tax, one round-off, inclusive tax not added twice', async () => {
  app.db.upsertSettings({ country: 'AE', currency: 'AED' }); // still unregistered, which outside India changes nothing without a pack
  const exclusive = await product({ price: 351, tax_type: 'exclusive', tax_rate: 12 });
  const inclusive = await product({ price: 105, tax_type: 'inclusive', tax_rate: 12 });
  const none = await product({ price: 100 });
  const first = await order([{ product_id: exclusive.id, quantity: 1 }]);
  assert.equal(first.tax_amount, 42.12);
  assert.deepEqual([first.round_off, first.total], [0, 393.12]);
  assert.deepEqual(JSON.parse(first.tax_breakdown).map((line) => line.title), ['Tax']);
  assert.equal(first.tax_snapshot, null);
  const second = await order([{ product_id: inclusive.id }, { product_id: none.id }]);
  assert.deepEqual([second.subtotal, second.tax_amount, second.total], [205, 11.25, 205]);
  assert.equal(second.items[0].total, 105);
  const bill = await billFor(first.id);
  assert.equal(bill.tax_breakdown, first.tax_breakdown);
  const discounted = ok(await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'fixed', value: 51 })).bill;
  assert.deepEqual([discounted.tax_amount, discounted.total, discounted.balance], [42.12, 342.12, 342.12]);
  app.db.upsertSettings({ country: 'IN', currency: 'INR' });
});

test('create, add, cancel and restore agree with the preview', async () => {
  const a = await product({ price: 99.5, tax_type: 'exclusive' });
  const b = await product({ price: 45.25, tax_type: 'inclusive', kind: 'retail' });
  const lineA = { product_id: a.id, quantity: 3, discount_amount: 10, addons: [{ name: 'Wash', price: 20 }] };
  const lineB = { product_id: b.id, quantity: 2 };
  const same = (row, summary) => {
    for (const key of ['subtotal', 'tax_amount', 'round_off', 'total']) assert.equal(row[key], summary[key], key);
    assert.deepEqual(JSON.parse(row.tax_breakdown), summary.tax_breakdown);
  };
  const created = await order([lineA]);
  same(created, await preview([lineA]));
  const added = ok(await app.call('POST', `/orders/${created.id}/items`, { items: [lineB] })).order;
  same(added, await preview([lineA, lineB]));
  const itemB = added.items[1].id;
  same(ok(await app.call('PATCH', `/orders/${created.id}/items/${itemB}/cancel`)).order, await preview([lineA]));
  same(ok(await app.call('PATCH', `/order-items/${created.id}/items/${itemB}/restore`)).order, await preview([lineA, lineB]));
});

test('client amounts are checked and nothing is written when they are wrong', async () => {
  const p = await product({ price: 100, track_inventory: true, stock_quantity: 3 });
  const count = () => app.db.getDatabase().prepare('SELECT COUNT(*) n FROM orders').get().n;
  const start = count();
  for (const bad of [
    { discount_amount: -1 }, { discount_amount: 101 }, { discount_amount: 'x' }, { quantity: 0 }, { quantity: 1.5 }, { quantity: -2 },
    { addons: [{ price: -5 }] }, { addons: [{ price: 'NaN' }] }, { addons: 'none' }, { product_id: 'missing' },
  ]) {
    const items = [{ product_id: p.id, quantity: 1, ...bad }];
    assert.equal((await app.call('POST', '/orders', { items })).status, 400, JSON.stringify(bad));
    assert.equal((await app.call('POST', '/tax/preview', { items })).status, 400, JSON.stringify(bad));
  }
  const split = await app.call('POST', '/orders', { items: [{ product_id: p.id, quantity: 2 }, { product_id: p.id, quantity: 2 }] });
  assert.equal(split.status, 400);
  assert.equal(count(), start);
  assert.equal(app.db.getDatabase().prepare('SELECT stock_quantity s FROM products WHERE id = ?').get(p.id).s, 3);
});

test('the order belongs to the signed-in user, whatever the body says', async () => {
  const p = await product({});
  const me = ok(await app.call('GET', '/auth/me')).user.id;
  assert.equal((await order([{ product_id: p.id }], { user_id: 'someone-else' })).user_id, me);
});

test('changing items updates an unpaid bill and is refused once paid', async () => {
  const p = await product({ price: 100 });
  const o = await order([{ product_id: p.id }, { product_id: p.id }]);
  const bill = await billFor(o.id);
  ok(await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'percentage', value: 10 }));
  ok(await app.call('PATCH', `/orders/${o.id}/items/${o.items[0].id}/cancel`));
  const updated = ok(await app.call('GET', `/bills/${bill.id}`)).bill;
  assert.deepEqual([updated.subtotal, updated.discount_amount, updated.total, updated.balance], [100, 10, 90, 90]);
  ok(await pay(bill.id, { method: 'cash' }));
  assert.equal((await app.call('PATCH', `/orders/${o.id}/items/${o.items[1].id}/cancel`)).status, 409);
  assert.equal(ok(await app.call('GET', `/orders/${o.id}`)).order.total, 90);
});

test('totals round to the currency: whole rupees, cents, fils and yen', async () => {
  app.db.upsertSettings({ country: 'KW' });
  for (const [currency, price, rate, tax, total] of [
    ['INR', 100.4, 0, 0, 100], ['USD', 9.99, 7.25, 0.72, 10.71], ['KWD', 1.255, 5, 0.063, 1.318], ['JPY', 333, 10, 33, 366],
  ]) {
    useCurrency(currency);
    const p = await product({ price, tax_type: 'exclusive', tax_rate: rate });
    const o = await order([{ product_id: p.id }]);
    assert.deepEqual([o.tax_amount, o.total], [tax, total], currency);
  }
  app.db.upsertSettings({ country: 'IN', currency: 'INR' });
});

test('payments: an explicit zero closes a free bill', async () => {
  const p = await product({ price: 100 });
  const o = await order([{ product_id: p.id }]);
  const bill = await billFor(o.id);
  assert.equal((await pay(bill.id, { method: 'cash', amount: 0 })).status, 400);
  ok(await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'percentage', value: 100 }));
  assert.equal(ok(await pay(bill.id, { method: 'cash', amount: 0 })).bill.payment_status, 'paid');
  assert.equal(ok(await app.call('GET', `/orders/${o.id}`)).order.status, 'completed');
});

test('a part-paid bill never drops below what was paid, and closes when it is covered', async () => {
  const p = await product({ price: 100 });
  const o = await order([{ product_id: p.id }, { product_id: p.id }]);
  const bill = await billFor(o.id);
  const discount = (value) => app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'fixed', value });
  const read = async () => ok(await app.call('GET', `/bills/${bill.id}`)).bill;
  ok(await pay(bill.id, { method: 'cash', amount: 150 }));
  assert.equal((await app.call('PATCH', `/orders/${o.id}/items/${o.items[0].id}/cancel`)).status, 409);
  assert.equal((await discount(51)).status, 409);
  assert.deepEqual([(await read()).total, (await read()).balance], [200, 50]);
  assert.equal(ok(await app.call('GET', `/orders/${o.id}`)).order.items[0].status, 'pending');
  ok(await discount(50));
  const covered = await read();
  assert.deepEqual([covered.payment_status, covered.paid_amount, covered.total, covered.balance], ['paid', 150, 150, 0]);
  assert.ok(covered.paid_at);
  assert.equal(ok(await app.call('GET', `/orders/${o.id}`)).order.status, 'completed');
});

test('restoring needs stock, and completed orders keep their items', async () => {
  const p = await product({ price: 100, track_inventory: true, stock_quantity: 1 });
  const stock = () => app.db.getDatabase().prepare('SELECT stock_quantity s FROM products WHERE id = ?').get(p.id).s;
  const first = await order([{ product_id: p.id }]);
  const item = `/orders/${first.id}/items/${first.items[0].id}`;
  ok(await app.call('PATCH', `${item}/cancel`));
  const second = await order([{ product_id: p.id }]);
  assert.equal((await app.call('PATCH', `${item}/restore`)).status, 409);
  assert.equal(stock(), 0);
  ok(await app.call('PATCH', `/orders/${second.id}/status`, { status: 'completed' }));
  assert.equal((await app.call('PATCH', `/orders/${second.id}/items/${second.items[0].id}/cancel`)).status, 409);
  assert.equal(stock(), 0);
});
