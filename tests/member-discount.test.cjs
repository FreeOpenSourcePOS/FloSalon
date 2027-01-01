// The member discount, and what else combines with it: docs/design/repeat-visits.md 4.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { salon } = require('./helpers/prepaid.cjs');

let s, facial, wash, shampoo, plan;
before(async () => {
  s = await salon();
  facial = await s.service();
  wash = await s.service({ name: 'Wash', price: 400 });
  shampoo = await s.service({ name: 'Shampoo', price: 200, kind: 'retail' });
  plan = await s.plan({
    kind: 'membership', name: 'Gold', price: 2000, valid_count: 1, valid_unit: 'month', services_percent: 20, products_percent: 10,
    groups: [{ service_ids: [wash.id], sessions: 2 }],
  });
});
after(() => s.close());

const line = (product, extra = {}) => ({ product_id: product.id, quantity: 1, ...extra });
const member = async () => {
  const client = await s.client();
  return { client, held: await s.sellPlan(plan, client) };
};
const figures = (orderId) => s.items(orderId).map((item) => [item.discount_amount, item.member_discount, item.total]);

test('a member gets the percent by itself, on services and on products', async () => {
  const { client, held } = await member();
  assert.equal(held.bill.total, 2000);
  const order = await s.order([line(facial), line(shampoo)], client);
  assert.deepEqual(figures(order.id), [[200, 200, 800], [20, 20, 180]]);
  assert.equal(order.total, 980);
  assert.deepEqual(figures((await s.order([line(facial)], await s.client())).id), [[0, 0, 1000]]);
});

test('the larger of a hand discount and the member percent applies, not both', async () => {
  const { client } = await member();
  const small = await s.call('POST', '/orders', { customer_id: client, items: [line(facial, { discount_amount: 50 })], discount_reason: 'regular' });
  assert.deepEqual(figures(small.order.id), [[200, 200, 800]]);
  const large = await s.call('POST', '/orders', { customer_id: client, items: [line(facial, { discount_amount: 300 })], discount_reason: 'regular' });
  assert.deepEqual(figures(large.order.id), [[300, 0, 700]]);
});

test('a bill discount applies after it, and the member part needs no approval', async () => {
  const { client } = await member();
  const cashier = await s.signIn('cashier');
  const { order } = await s.call('POST', '/orders', { customer_id: client, items: [line(facial)] }, cashier);
  const bill = await s.bill(order);
  const done = await s.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'percentage', value: 10, reason: 'regular' }, cashier);
  assert.equal(done.bill.total, 720);
});

test('covered lines and sales of prepaid get no percent, and it is taken with a voucher like any discount', async () => {
  const { client, held } = await member();
  const order = await s.order([s.use(wash, held), { product_id: plan.product_id, quantity: 1, sale: { plan_id: plan.id } }], client);
  assert.deepEqual(figures(order.id), [[0, 0, 0], [0, 0, 2000]]);

  const voucher = await s.sellVoucher(500);
  const next = await s.order([line(facial)], client);
  const bill = await s.bill(next);
  const paid = s.ok(await s.pay(bill, { method: 'prepaid_voucher', code: voucher.code }));
  assert.equal(paid.bill.balance, 300);
});

test('a renewal starts the day after the old one ends, and a lapsed membership gives nothing', async () => {
  const { client, held } = await member();
  const renewed = await s.sellPlan(plan, client);
  const nextDay = new Date(`${held.ends_on}T00:00:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  assert.equal(renewed.starts_on, nextDay.toISOString().slice(0, 10));

  s.sql("UPDATE prepaid SET starts_on = '2000-01-01', ends_on = '2000-02-01' WHERE customer_id = ?").run(client);
  assert.deepEqual(figures((await s.order([line(facial)], client)).id), [[0, 0, 1000]]);
});

test('a membership is worth its sessions at most, and is taxed at the sale', async () => {
  const { held } = await member();
  assert.equal(held.tax_at, 'sale');
  assert.equal(held.groups[0].value_left, 800);
  assert.ok(held.bill.tax_amount > 0);
});
