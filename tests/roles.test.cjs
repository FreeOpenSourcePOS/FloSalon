// The roles in the screens (docs/design/money.md 8): where each starts, and what a ticket says after a refund.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { canOpen, firstScreen } = require('../frontend/src/lib/navigation.ts');
const { PERMISSIONS, ROLE_KEYS, roleHasPermission } = require('../dist/shared/permissions');

let app;
before(async () => { app = await startApp(); });
after(() => app.close());

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };

test('each role starts on a screen it may open', () => {
  const starts = { owner: '/pos', manager: '/pos', cashier: '/pos', stylist: '/pos', assistant: '/appointments', accountant: '/dashboard' };
  for (const role of ROLE_KEYS) {
    const permissions = Object.keys(PERMISSIONS).filter((id) => roleHasPermission(role, id));
    assert.equal(firstScreen(permissions), starts[role], role);
    assert.ok(canOpen(starts[role], permissions), role);
  }
  assert.equal(firstScreen([]), '/settings');
});

test('on a phone, whoever only has their own appointments starts on their day', () => {
  const starts = { owner: '/pos', manager: '/pos', cashier: '/pos', stylist: '/my-day', assistant: '/my-day', accountant: '/dashboard' };
  for (const role of ROLE_KEYS) {
    const permissions = Object.keys(PERMISSIONS).filter((id) => roleHasPermission(role, id));
    assert.equal(firstScreen(permissions, true), starts[role], role);
    assert.ok(canOpen(starts[role], permissions), role);
  }
});

test('a ticket says it was refunded, in part or in full, and its bill stays as it was', async () => {
  const { product } = ok(await app.call('POST', '/products', { name: 'Cut', price: 100 }));
  const { order } = ok(await app.call('POST', '/orders', { items: [{ product_id: product.id, quantity: 2 }] }));
  const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
  ok(await app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash' }));
  const read = async () => {
    const listed = ok(await app.call('GET', '/orders')).orders.find((row) => row.id === order.id);
    const one = ok(await app.call('GET', `/orders/${order.id}`)).order;
    assert.equal(listed.refund, one.refund);
    return one;
  };
  const refundOne = async () => {
    const [line] = ok(await app.call('GET', `/refunds/refundable/${bill.id}`)).lines;
    ok(await app.call('POST', '/refunds', {
      bill_id: bill.id, client_request_id: crypto.randomUUID(), reason: 'not_satisfied',
      lines: [{ order_item_id: line.order_item_id, quantity: 1, amount: bill.total / 2 }], back: [{ method: 'cash', amount: bill.total / 2 }],
    }));
  };
  const paid = await read();
  assert.equal(paid.refund, null);
  await refundOne();
  assert.equal((await read()).refund, 'part');
  await refundOne();
  const full = await read();
  assert.equal(full.refund, 'full');
  assert.deepEqual(full.bill, paid.bill);
});
