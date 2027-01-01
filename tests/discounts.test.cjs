// Discount limits, changed prices and add-on prices (docs/design/money.md 5).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app;
const as = {};
const ids = {};
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const orderRow = (id) => sql('SELECT * FROM orders WHERE id = ?').get(id);
const itemRow = (id) => sql('SELECT * FROM order_items WHERE id = ?').get(id);
const logged = (action) => sql('SELECT * FROM audit_log WHERE action = ? ORDER BY rowid DESC').get(action);

before(async () => {
  app = await startApp();
  as.owner = app.token;
  ids.owner = sql('SELECT id FROM users').get().id;
  for (const [role, pin] of [['manager', '1111'], ['cashier', '2222'], ['stylist', '']]) {
    const email = `${role}@example.com`;
    ids[role] = ok(await app.call('POST', '/staff', { name: role, email, password: 'some-pass', role, pin })).staff.id;
    as[role] = ok(await app.call('POST', '/auth/login', { email, password: 'some-pass' }, '')).access_token;
  }
});
after(() => app.close());

const product = async (fields) => ok(await app.call('POST', '/products', { name: 'Item', price: 100, ...fields })).product;
const order = async (items, extra, who = 'owner') => ok(await app.call('POST', '/orders', { items, ...extra }, as[who])).order;
const billFor = async (ticket) => ok(await app.call('POST', '/bills/generate', { order_id: ticket.id })).bill;
const discount = (bill, body, who) => app.call('POST', `/bills/${bill.id}/applyDiscount`, { reason: 'regular', ...body }, as[who]);
const price = (ticket, item, body, who) => app.call('POST', `/orders/${ticket.id}/items/${item.id}/price`, { reason: 'agreed', ...body }, as[who]);
const manager = () => ({ approver_id: ids.manager, pin: '1111' });

test('each role takes off up to its limit, and more needs a manager or owner', async () => {
  const p = await product({ price: 1000 });
  for (const [role, allowed, refused] of [['owner', 100, null], ['manager', 100, null], ['cashier', 10, 11]]) {
    const bill = await billFor(await order([{ product_id: p.id }]));
    ok(await discount(bill, { type: 'percentage', value: allowed }, role));
    if (refused === null) continue;
    const other = await billFor(await order([{ product_id: p.id }]));
    const res = await discount(other, { type: 'percentage', value: refused }, role);
    assert.deepEqual([res.status, res.body.code, res.body.percent, res.body.limit], [403, 'approval_needed', refused, 10]);
    assert.equal(orderRow(other.order_id).discount_amount, 0);
  }
  // Staff cannot reach bills; on a new ticket their limit is nothing.
  const res = await app.call('POST', '/orders', { items: [{ product_id: p.id, discount_amount: 1 }], discount_reason: 'friend' }, as.stylist);
  assert.deepEqual([res.status, res.body.limit], [403, 0]);
  assert.equal((await app.call('POST', '/bills/1/applyDiscount', { type: 'fixed', value: 1 }, as.stylist)).status, 403);
});

test('an approval is checked and recorded with who and why', async () => {
  const p = await product({ price: 1000 });
  const bill = await billFor(await order([{ product_id: p.id }]));
  const body = { type: 'fixed', value: 250, reason: 'wrong colour' };
  assert.equal((await discount(bill, { ...body, approval: { approver_id: ids.manager, pin: '0000' } }, 'cashier')).body.code, 'wrong_pin');
  const done = ok(await discount(bill, { ...body, approval: manager() }, 'cashier')).bill;
  assert.deepEqual([done.discount_amount, done.total, done.discount_reason], [250, 750, 'wrong colour']);
  const saved = orderRow(bill.order_id);
  assert.deepEqual([saved.discount_by, saved.discount_approved_by], [ids.cashier, ids.manager]);
  const entry = logged('discount.set');
  assert.deepEqual([entry.user_id, entry.approved_by, entry.amount, entry.reason], [ids.cashier, ids.manager, 250, 'wrong colour']);

  // Making it smaller or taking it away needs nobody; taking it away needs no reason either.
  ok(await discount(bill, { type: 'fixed', value: 200 }, 'cashier'));
  ok(await discount(bill, { type: 'fixed', value: 0, reason: '' }, 'cashier'));
  assert.equal(orderRow(bill.order_id).discount_approved_by, null);
  assert.equal((await discount(bill, { type: 'fixed', value: 5, reason: '  ' }, 'cashier')).status, 400);
  assert.equal((await discount(bill, { type: 'fixed', value: 5, reason: '' }, 'manager')).status, 400);
});

test('line discounts at the sale count, together with the bill discount', async () => {
  const p = await product({ price: 100 });
  const post = (body) => app.call('POST', '/orders', body, as.cashier);
  assert.equal((await post({ items: [{ product_id: p.id, discount_amount: 10 }] })).status, 400, 'no reason');
  const first = ok(await post({ items: [{ product_id: p.id, discount_amount: 10 }], discount_reason: 'regular' })).order;
  assert.equal(first.discount_by, ids.cashier);
  assert.equal((await discount(await billFor(first), { type: 'fixed', value: 1 }, 'cashier')).status, 403);
  assert.equal((await post({ items: [{ product_id: p.id, discount_amount: 20 }], discount_reason: 'regular' })).status, 403);
  ok(await post({ items: [{ product_id: p.id, discount_amount: 20 }], discount_reason: 'regular', approval: manager() }));

  const open = ok(await post({ items: [{ product_id: p.id }] })).order;
  const more = { items: [{ product_id: p.id, discount_amount: 50 }], discount_reason: 'regular' };
  assert.equal((await app.call('POST', `/orders/${open.id}/items`, more, as.cashier)).status, 403);
  assert.equal(sql('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?').get(open.id).n, 1);
  ok(await app.call('POST', `/orders/${open.id}/items`, { ...more, approval: manager() }, as.cashier));
});

test('a fixed discount that grows past the limit as lines go is checked again', async () => {
  const p = await product({ price: 100 });
  const make = async () => {
    const ticket = await order([{ product_id: p.id }, { product_id: p.id }], {}, 'cashier');
    ok(await discount(await billFor(ticket), { type: 'fixed', value: 20 }, 'cashier'));
    return ticket;
  };
  const cancel = (ticket, who) => app.call('PATCH', `/orders/${ticket.id}/items/${ticket.items[1].id}/cancel`, {}, as[who]);
  // 20 of 100 is past the front desk's 10%, and a manager may take that off anyway.
  const ticket = await make();
  ok(await cancel(ticket, 'manager'));
  assert.equal(orderRow(ticket.id).total, 80);

  ok(await app.call('PUT', '/discounts/limits', { limits: { manager: 15 } }));
  const other = await make();
  const res = await cancel(other, 'manager');
  assert.deepEqual([res.status, res.body.code, res.body.percent], [403, 'approval_needed', 20]);
  assert.equal(itemRow(other.items[1].id).status, 'pending');
  ok(await app.call('PATCH', `/orders/${other.id}/items/${other.items[1].id}/cancel`, { approval: { approver_id: ids.owner, pin: 'x' } }, as.owner));
  ok(await app.call('PUT', '/discounts/limits', { limits: { manager: 100 } }));
});

test('a lowered price counts against the limit, a raised one does not', async () => {
  const p = await product({ price: 200 });
  const ticket = await order([{ product_id: p.id, quantity: 2 }], {}, 'cashier');
  const [item] = ticket.items;
  assert.equal(item.list_price, 200);
  assert.equal((await price(ticket, item, { price: 190, reason: '' }, 'cashier')).status, 400);
  assert.equal((await price(ticket, item, { price: -1 }, 'cashier')).status, 400);
  // Someone else's ticket does not exist for staff.
  assert.equal((await price(ticket, item, { price: 100 }, 'stylist')).status, 404);
  assert.equal((await price(ticket, item, { price: 150 }, 'cashier')).body.percent, 25);
  assert.equal(itemRow(item.id).unit_price, 200);

  const raised = ok(await price(ticket, item, { price: 250 }, 'cashier')).order;
  assert.deepEqual([raised.total, itemRow(item.id).list_price, itemRow(item.id).price_approved_by], [500, 200, null]);
  ok(await price(ticket, item, { price: 180 }, 'cashier'));
  const lowered = ok(await price(ticket, item, { price: 150, approval: manager() }, 'cashier')).order;
  assert.deepEqual([lowered.subtotal, lowered.total], [300, 300]);
  const row = itemRow(item.id);
  assert.deepEqual([row.list_price, row.price_reason, row.price_changed_by, row.price_approved_by], [200, 'agreed', ids.cashier, ids.manager]);
  const entry = logged('price.changed');
  assert.deepEqual([entry.approved_by, entry.amount, JSON.parse(entry.before).price], [ids.manager, 150, 180]);

  ok(await app.call('POST', `/bills/${(await billFor(ticket)).id}/payment`, { method: 'card' }));
  assert.equal((await price(ticket, item, { price: 100 }, 'owner')).status, 409);
});

test('a price below the discount on the line, or below what is paid, is refused', async () => {
  const p = await product({ price: 100 });
  const ticket = await order([{ product_id: p.id, discount_amount: 40 }]);
  assert.equal((await price(ticket, ticket.items[0], { price: 30 }, 'owner')).status, 400);
  const other = await order([{ product_id: p.id }]);
  ok(await app.call('POST', `/bills/${(await billFor(other)).id}/payment`, { method: 'card', amount: 60 }));
  assert.equal((await price(other, other.items[0], { price: 50 }, 'owner')).status, 409);
  assert.equal(itemRow(other.items[0].id).unit_price, 100);
});

test('add-on prices come from the catalogue', async () => {
  const p = await product({ price: 100 });
  const group = ok(await app.call('POST', '/addon-groups', { name: 'Extras', addons: [{ name: 'Wash', price: 30 }] })).addon_group;
  const id = group.addons[0].id;
  for (const who of ['cashier', 'owner']) {
    const ticket = await order([{ product_id: p.id, addons: [{ id, price: 1, name: 'Free' }] }], {}, who);
    assert.equal(ticket.total, 130, who);
    assert.match(JSON.stringify(ticket.items[0].addons), /Wash/);
  }
  // Nobody without the catalogue can make up a price, which would also hide a discount.
  const made = [{ product_id: p.id, addons: [{ name: 'Fake', price: 900 }] }];
  assert.equal((await order(made, {}, 'cashier')).total, 100);
  assert.equal(ok(await app.call('POST', '/tax/preview', { items: made }, as.cashier)).summary.total, 100);
  assert.equal((await app.call('POST', '/orders', { items: [{ product_id: p.id, addons: [{ id: 'nope' }] }] })).status, 400);
});

test('a price change is taxed as the line was sold, exact in INR, KWD and JPY', async () => {
  for (const [currency, start, next, tax, total] of [
    ['INR', 100, 99.99, 5, 105],
    // Each half of the tax is rounded by itself: 0.083 + 0.083.
    ['KWD', 10, 3.335, 0.166, 3.501],
    ['JPY', 1000, 333, 16, 349],
  ]) {
    // No pack: the product's own rate, added on top.
    app.db.upsertSettings({ currency, tax_registered: 'true' });
    const p = await product({ price: start, tax_type: 'exclusive', tax_rate: 5 });
    const ticket = await order([{ product_id: p.id }]);
    const changed = ok(await price(ticket, ticket.items[0], { price: next }, 'owner')).order;
    assert.deepEqual([changed.subtotal, changed.tax_amount, changed.total], [next, tax, total], currency);
    const bill = await billFor(ticket);
    const less = ok(await discount(bill, { type: 'percentage', value: 100 }, 'owner')).bill;
    assert.ok(less.total >= 0 && itemRow(ticket.items[0].id).total >= 0, currency);
  }
  // A ticket from before tax snapshots keeps the rate it was charged at, not the product's rate of today.
  app.db.upsertSettings({ country: 'AE', currency: 'KWD' });
  const p = await product({ price: 10, tax_type: 'exclusive', tax_rate: 5 });
  const ticket = await order([{ product_id: p.id }]);
  assert.equal(orderRow(ticket.id).tax_snapshot, null);
  ok(await app.call('PUT', `/products/${p.id}`, { tax_rate: 20 }));
  const changed = ok(await price(ticket, ticket.items[0], { price: 3.335 }, 'owner')).order;
  assert.deepEqual([changed.subtotal, changed.tax_amount, changed.total], [3.335, 0.167, 3.502]);
  app.db.upsertSettings({ country: 'IN', currency: 'INR', tax_registered: 'false' });
});

test('a rounded percentage at the limit is not over it', async () => {
  app.db.upsertSettings({ currency: 'JPY' });
  const p = await product({ price: 5 });
  ok(await discount(await billFor(await order([{ product_id: p.id }])), { type: 'percentage', value: 10 }, 'cashier'));
  app.db.upsertSettings({ currency: 'INR' });
});

test('limits: everyone reads their own, settings changes the rest, nobody raises their own', async () => {
  assert.deepEqual(ok(await app.call('GET', '/discounts/limits', undefined, as.cashier)), { limit: 10 });
  const all = ok(await app.call('GET', '/discounts/limits'));
  assert.deepEqual([all.limit, all.limits.manager, all.limits.cashier, all.limits.stylist], [null, 100, 10, 0]);
  const put = (limits, who) => app.call('PUT', '/discounts/limits', { limits }, as[who]);
  assert.equal((await put({ cashier: 50 }, 'cashier')).status, 403);
  for (const bad of [{}, { cashier: 101 }, { cashier: -1 }, { cashier: '20' }]) assert.equal((await put(bad, 'owner')).status, 400);
  ok(await put({ manager: 30 }, 'owner'));
  assert.equal((await put({ manager: 100 }, 'manager')).status, 403);
  assert.equal((await put({ cashier: 40 }, 'manager')).status, 403);
  ok(await put({ cashier: 20 }, 'manager'));
  assert.equal((await app.call('PUT', '/settings/discount_limits', { value: '{}' }, as.manager)).status, 400);
  assert.equal(logged('discount_limits.change').user_id, ids.manager);
});
