const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app;
before(async () => { app = await startApp(); });
after(() => app.close());
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };

test('cancelling needs permission, returns stock once and is refused after a payment', async () => {
  const product = ok(await app.call('POST', '/products', { name: 'Gel', price: 100, kind: 'retail', track_inventory: true, stock_quantity: 10 })).product;
  const stock = () => app.db.getDatabase().prepare('SELECT stock_quantity AS n FROM products WHERE id = ?').get(product.id).n;
  const order = async () => ok(await app.call('POST', '/orders', { items: [{ product_id: product.id, quantity: 1 }, { product_id: product.id, quantity: 2 }] })).order;
  const cancel = (id, as) => app.call('PATCH', `/orders/${id}/status`, { status: 'cancelled' }, as);

  ok(await app.call('POST', '/staff', { name: 'Ravi', email: 'ravi@example.com', password: 'cashier-pass', role: 'cashier' }));
  const cashier = ok(await app.call('POST', '/auth/login', { email: 'ravi@example.com', password: 'cashier-pass' }, '')).access_token;

  const first = await order();
  assert.equal(stock(), 7);
  assert.equal((await cancel(first.id, cashier)).status, 403);
  const item = `/orders/${first.id}/items/${first.items[0].id}`;
  ok(await app.call('PATCH', `${item}/cancel`));
  assert.equal(stock(), 8);
  ok(await app.call('PATCH', `${item}/restore`));
  assert.equal(stock(), 7);
  ok(await app.call('PATCH', `${item}/cancel`));
  const bill = ok(await app.call('POST', '/bills/generate', { order_id: first.id })).bill;
  ok(await cancel(first.id));
  assert.equal(stock(), 10);
  assert.equal((await cancel(first.id)).status, 409);
  assert.equal((await app.call('PATCH', `${item}/restore`)).status, 409);
  assert.equal(stock(), 10);
  assert.equal((await app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash' })).status, 409);

  const second = await order();
  const partPaid = ok(await app.call('POST', '/bills/generate', { order_id: second.id })).bill;
  ok(await app.call('POST', `/bills/${partPaid.id}/payment`, { method: 'cash', amount: 1 }));
  assert.equal((await cancel(second.id)).status, 409);
  assert.equal(stock(), 7);
  assert.notEqual(first.order_number, second.order_number);
  assert.equal(ok(await app.call('GET', '/orders?today=1')).orders.length, 2);
});

test('customer details can be cleared, and fields left out are kept', async () => {
  const { customer } = ok(await app.call('POST', '/customers', { name: 'Tara', phone: '98765 11111', email: 't@example.com', notes: 'No fragrance' }));
  const changed = ok(await app.call('PUT', `/customers/${customer.id}`, { email: '' })).customer;
  assert.equal(changed.email, null);
  assert.equal(changed.notes, 'No fragrance');
  assert.equal(changed.phone, customer.phone);
  assert.equal(ok(await app.call('PUT', `/customers/${customer.id}`, { phone: '' })).customer.phone, null);
});
