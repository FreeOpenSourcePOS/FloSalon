// Selling and using on a ticket, and every way back: docs/design/repeat-visits.md 2, 3 and 9.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { salon } = require('./helpers/prepaid.cjs');

let s, facial, wash, plan;
before(async () => {
  s = await salon();
  facial = await s.service();
  wash = await s.service({ name: 'Wash', price: 200 });
  plan = await s.plan({ price: 5400, groups: [{ service_ids: [facial.id], sessions: 6 }] });
});
after(() => s.close());

const line = () => ({ product_id: plan.product_id, quantity: 1, sale: { plan_id: plan.id } });
const left = async (held) => (await s.holding(held.id)).balance;
const full = { sessions: 6, amount: 5400 };

test('a plan is sold at the price of the plan, to a client, and starts only when paid in full', async () => {
  assert.equal((await s.app.call('POST', '/orders', { items: [line()] })).body.code, 'needs_client');
  const client = await s.client();
  const order = await s.order([{ ...line(), unit_price: 1, price: 1 }], client);
  const bill = await s.bill(order);
  assert.equal(bill.total, 5400);
  const id = s.items(order.id)[0].prepaid_id;
  s.ok(await s.pay(bill, { amount: 1000 }));
  assert.equal((await s.holding(id)).status, 'pending');
  assert.equal(s.entries(id).length, 0);
  s.ok(await s.pay(bill, { amount: 4400 }));
  const held = await s.holding(id);
  assert.equal(held.status, 'active');
  assert.deepEqual(held.balance, full);
  assert.ok(held.ends_on > held.starts_on);

  // Selling earns no commission: nobody performed it.
  assert.equal(s.sql('SELECT COUNT(*) AS n FROM commission_entries WHERE bill_id = ?').get(bill.id).n, 0);
});

test('only someone who may use prepaid can sell or use it', async () => {
  const client = await s.client();
  const stylist = await s.signIn('stylist');
  assert.equal((await s.app.call('POST', '/orders', { items: [line()], customer_id: client }, stylist)).status, 403);
});

test('a session is held on the ticket, comes back when the line or the ticket is cancelled, and is taken off on request', async () => {
  const client = await s.client();
  const held = await s.sellPlan(plan, client);

  const order = await s.order([s.use(facial, held), { product_id: wash.id, quantity: 1 }], client);
  const [used] = s.items(order.id);
  assert.equal(used.prepaid_cover, 1000);
  assert.equal(used.total, 0);
  assert.equal(used.discount_amount, 0);
  assert.equal(order.total, 200);
  assert.equal((await left(held)).sessions, 5);
  // A held session blocks cancelling and refunding the package.
  const version = (await s.holding(held.id)).version;
  assert.equal((await s.action(held, 'cancel', { version, reason: 'x' })).body.code, 'in_use');

  await s.call('PATCH', `/orders/${order.id}/status`, { status: 'cancelled', reason: 'went home' });
  assert.deepEqual(await left(held), full);

  const second = await s.order([s.use(facial, held)], client);
  const item = s.items(second.id)[0];
  await s.call('DELETE', `/orders/${second.id}/items/${item.id}/prepaid`);
  assert.deepEqual(await left(held), full);
  assert.equal(s.items(second.id)[0].total, 1000);
  // Put on twice takes one.
  for (let n = 0; n < 2; n++) await s.call('PUT', `/orders/${second.id}/items/${item.id}/prepaid`, { prepaid_id: held.id, group: 0 });
  assert.equal((await left(held)).sessions, 5);
  await s.call('PATCH', `/order-items/${second.id}/items/${item.id}/cancel`, {});
  assert.deepEqual(await left(held), full);
  // Restoring the line does not use the package again.
  await s.call('PATCH', `/order-items/${second.id}/items/${item.id}/restore`, {});
  assert.deepEqual(await left(held), full);
  assert.equal(s.items(second.id)[0].total, 1000);
  assert.equal(s.items(second.id)[0].prepaid_group, null);
  s.sound();
});

test('a cancelled sale line sells nothing, and restoring it does again; it takes no add-ons and one at a time', async () => {
  const client = await s.client();
  const order = await s.order([line(), { product_id: wash.id, quantity: 1 }], client);
  const item = s.items(order.id)[0];
  await s.call('PATCH', `/order-items/${order.id}/items/${item.id}/cancel`, {});
  assert.equal((await s.holding(item.prepaid_id)).status, 'cancelled');
  await s.call('PATCH', `/order-items/${order.id}/items/${item.id}/restore`, {});
  assert.equal((await s.holding(item.prepaid_id)).status, 'pending');
  for (const bad of [{ ...line(), quantity: 2 }, { ...line(), addons: [{ id: 'x', price: 5 }] }]) {
    assert.equal((await s.app.call('POST', '/orders', { items: [bad], customer_id: client })).status, 400);
  }
});

test('only the holder or a named person may use it, and only for what it covers', async () => {
  const client = await s.client();
  const friend = await s.client('Ravi');
  const stranger = await s.client('Sam');
  const held = await s.sellPlan(plan, client);
  const refused = async (items, customer, code) => {
    const res = await s.app.call('POST', '/orders', { items, customer_id: customer });
    assert.equal(res.body.code, code, JSON.stringify(res.body));
  };
  await refused([s.use(facial, held)], stranger, 'not_holder');
  await refused([s.use(wash, held)], client, 'not_covered');
  await refused([{ ...s.use(facial, held), quantity: 7 }], client, 'not_enough');

  s.ok(await s.action(held, 'people', { version: (await s.holding(held.id)).version, customer_ids: [friend] }));
  const order = await s.order([s.use(facial, held)], friend);
  // The ticket goes to someone else: the session is not theirs to use.
  s.ok(await s.app.call('DELETE', `/orders/${order.id}/items/${s.items(order.id)[0].id}/prepaid`));
  assert.deepEqual(await left(held), full);
});

test('sold and used on one ticket: the session gets its value at payment', async () => {
  const client = await s.client();
  const order = await s.order([line()], client);
  const id = s.items(order.id)[0].prepaid_id;
  await s.call('POST', `/orders/${order.id}/items`, { items: [{ product_id: facial.id, quantity: 1, use: { prepaid_id: id, group: 0 } }] });
  const bill = await s.bill(order);
  assert.equal(bill.total, 5400);
  s.ok(await s.pay(bill));
  assert.deepEqual(await left({ id }), { sessions: 5, amount: 4500 });
  assert.deepEqual(s.entries(id).map((row) => [row.reason, row.sessions, row.amount, row.bill_id]),
    [['used', -1, -900, bill.id], ['sold', 6, 5400, bill.id]]);
  s.sound();
});

test('cancelling a part-paid sale is refused; cancelling an unpaid one also undoes a same-day use', async () => {
  const client = await s.client();
  const order = await s.order([line()], client);
  const id = s.items(order.id)[0].prepaid_id;
  await s.call('POST', `/orders/${order.id}/items`, { items: [{ product_id: facial.id, quantity: 1, use: { prepaid_id: id, group: 0 } }] });
  const other = await s.order([line()], client);
  const bill = await s.bill(other);
  s.ok(await s.pay(bill, { amount: 100 }));
  assert.equal((await s.app.call('PATCH', `/orders/${other.id}/status`, { status: 'cancelled', reason: 'x' })).status, 409);

  await s.call('PATCH', `/orders/${order.id}/status`, { status: 'cancelled', reason: 'x' });
  assert.equal((await s.holding(id)).status, 'cancelled');
  const net = s.sql('SELECT COALESCE(SUM(sessions), 0) AS sessions, COALESCE(SUM(amount), 0) AS amount FROM prepaid_entries WHERE prepaid_id = ?').get(id);
  assert.deepEqual(net, { sessions: 0, amount: 0 });
});

const refundBody = (bill, item, amount, back) => ({
  bill_id: bill.id, client_request_id: s.requestId(), reason: 'not_satisfied',
  lines: [{ order_item_id: item.id, quantity: 0, amount }], back,
});

test('the sale line is refunded from the package only, and that closes it with what is unused', async () => {
  const client = await s.client();
  const held = await s.sellPlan(plan, client);
  await s.sale([s.use(facial, held)], client);

  const refundable = await s.call('GET', `/refunds/refundable/${held.bill.id}`);
  assert.equal(refundable.lines[0].prepaid, true);
  assert.equal(refundable.lines[0].left, 0);
  // The package's own refund form reads this one.
  assert.equal(refundable.lines[0].prepaid_left, held.bill.total);
  const direct = await s.app.call('POST', '/refunds', refundBody(held.bill, held.item, 5400, [{ method: 'cash', amount: 5400 }]));
  assert.equal(direct.status, 409);
  assert.equal(direct.body.code, 'use_package_refund');

  const version = (await s.holding(held.id)).version;
  const body = { version, fee: 500, back: [{ method: 'cash', amount: 4000 }], reason: 'not_satisfied', client_request_id: s.requestId() };
  const wrong = await s.action(held, 'refund', { ...body, back: [{ method: 'cash', amount: 4500 }] });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.refund, 4000);
  const done = s.ok(await s.action(held, 'refund', body));
  assert.equal(done.refund.total, 4000);
  assert.equal(done.holding.status, 'cancelled');
  assert.deepEqual(done.holding.balance, { sessions: 0, amount: 0 });
  assert.equal(s.ok(await s.action(held, 'refund', body)).refund.id, done.refund.id);
  assert.equal(s.sql('SELECT COUNT(*) AS n FROM refunds WHERE bill_id = ?').get(held.bill.id).n, 1);
  assert.equal(s.sql("SELECT SUM(amount) AS n FROM prepaid_entries WHERE prepaid_id = ? AND reason = 'refund'").get(held.id).n, -4000);
  s.sound();
});

test('cancelling a holding takes what is left, and extending it needs a date from today on', async () => {
  const client = await s.client();
  const held = await s.sellPlan(plan, client);
  const version = async () => (await s.holding(held.id)).version;
  assert.equal((await s.action(held, 'extend', { version: await version(), ends_on: '2000-01-01', reason: 'x' })).status, 400);
  assert.equal(s.ok(await s.action(held, 'extend', { version: await version(), ends_on: null, reason: 'ill' })).holding.ends_on, null);
  s.ok(await s.action(held, 'cancel', { version: await version(), reason: 'moved away' }));
  assert.deepEqual(await left(held), { sessions: 0, amount: 0 });
  assert.equal((await s.app.call('POST', '/orders', { items: [s.use(facial, held)], customer_id: client })).body.code, 'not_active');
});

test('what a ticket used on a paid bill can be given back by hand, once', async () => {
  const client = await s.client();
  const held = await s.sellPlan(plan, client);
  const { items } = await s.sale([s.use(facial, held)], client);
  const body = { version: (await s.holding(held.id)).version, order_item_id: items[0].id, reason: 'redo', client_request_id: s.requestId() };
  s.ok(await s.action(held, 'give-back', body));
  s.ok(await s.action(held, 'give-back', body));
  assert.deepEqual(await left(held), full);
  assert.equal((await s.action(held, 'give-back', { ...body, version: (await s.holding(held.id)).version, client_request_id: s.requestId() })).status, 400);
  s.sound();
});

test('a use that was taxed at use is refunded on the bill, and the session comes back with it', async () => {
  s.sql("UPDATE products SET is_active = 0 WHERE kind = 'service' AND id NOT IN (?, ?)").run(facial.id, wash.id);
  await s.call('PUT', '/prepaid/settings', { tax_when_package: 'use' });
  try {
    const client = await s.client();
    const held = await s.sellPlan(plan, client);
    assert.equal(held.tax_at, 'use');
    const order = await s.order([s.use(facial, held), { product_id: wash.id, quantity: 1 }], client);
    assert.equal(order.prepaid_due, 900);
    const bill = await s.bill(order);
    assert.equal(bill.total, 1100);
    // A part payment does not take the package's share.
    s.ok(await s.pay(bill, { amount: 100 }));
    assert.equal(s.sql("SELECT COUNT(*) AS n FROM payments WHERE bill_id = ? AND method = 'prepaid_package'").get(bill.id).n, 0);
    assert.equal((await s.pay(bill, { method: 'card', amount: 200 })).status, 400);
    s.ok(await s.pay(bill, { amount: 100 }));
    const [used, other] = s.items(order.id);
    const rows = s.sql('SELECT * FROM payments WHERE bill_id = ? ORDER BY id').all(bill.id);
    const packaged = rows.find((row) => row.method === 'prepaid_package');
    assert.equal(packaged.amount, 900);
    const fixed = await s.app.call('POST', `/bills/${bill.id}/payments/${packaged.id}/correct`, { method: 'cash', reason: 'x' });
    assert.equal(fixed.status, 409);

    const hand = await s.action(held, 'give-back', {
      version: (await s.holding(held.id)).version, order_item_id: used.id, reason: 'x', client_request_id: s.requestId(),
    });
    assert.equal(hand.body.code, 'in_use');
    const whole = refundBody(bill, used, 900, [{ method: 'cash', amount: 900 }]);
    assert.equal((await s.app.call('POST', '/refunds', whole)).status, 409, 'the package share goes back to the package');
    const part = refundBody(bill, used, 400, [{ method: 'prepaid_package', amount: 400 }]);
    assert.equal((await s.app.call('POST', '/refunds', part)).status, 409, 'the whole line or none of it');
    s.ok(await s.app.call('POST', '/refunds', refundBody(bill, used, 900, [{ method: 'prepaid_package', amount: 900 }])));
    assert.deepEqual(await left(held), full);
    s.ok(await s.app.call('POST', '/refunds', refundBody(bill, other, 200, [{ method: 'cash', amount: 200 }])));
    assert.equal(s.sql('SELECT ROUND(SUM(amount), 2) AS n FROM payments WHERE bill_id = ?').get(bill.id).n, 0);
    s.sound();
  } finally {
    await s.call('PUT', '/prepaid/settings', { tax_when_package: 'pack' });
  }
});

test('refunding a bill whose session was taxed at the sale gives the session back only by hand', async () => {
  const client = await s.client();
  const held = await s.sellPlan(plan, client);
  const { bill, items } = await s.sale([s.use(facial, held), { product_id: wash.id, quantity: 1 }], client);
  s.ok(await s.app.call('POST', '/refunds', refundBody(bill, items[1], 200, [{ method: 'cash', amount: 200 }])));
  assert.equal((await left(held)).sessions, 5);
});

for (const [currency, price] of [['INR', 1000], ['KWD', 10], ['JPY', 1000]]) {
  test(`a use-taxed session whose value does not divide leaves nothing to pay and refunds cleanly in ${currency}`, async () => {
    const t = await salon({ currency });
    try {
      t.sql("UPDATE products SET is_active = 0 WHERE kind = 'service'").run();
      const cut = await t.service({ price });
      await t.call('PUT', '/prepaid/settings', { tax_when_package: 'use' });
      for (const total of [price * 5, price * 2]) {
        const bundle = await t.plan({ name: `Bundle ${total}`, price: total, groups: [{ service_ids: [cut.id], sessions: 3 }] });
        const client = await t.client();
        const held = await t.sellPlan(bundle, client);
        const { bill, items } = await t.sale([t.use(cut, held)], client);
        const rows = t.sql('SELECT method, amount FROM payments WHERE bill_id = ?').all(bill.id);
        assert.equal(rows.filter((row) => row.method !== 'prepaid_package').reduce((all, row) => all + row.amount, 0), 0);
        assert.equal(t.units(rows.reduce((all, row) => all + row.amount, 0)), t.units(bill.total));
        const amount = t.sql('SELECT total FROM order_items WHERE id = ?').get(items[0].id).total;
        const asked = (await t.call('GET', `/refunds/refundable/${bill.id}`)).lines[0].left;
        t.ok(await t.app.call('POST', '/refunds', {
          bill_id: bill.id, client_request_id: t.requestId(), reason: 'not_satisfied',
          lines: [{ order_item_id: items[0].id, quantity: 0, amount: asked }], back: [{ method: 'prepaid_package', amount: bill.total }],
        }));
        assert.ok(amount > 0);
        assert.equal((await t.holding(held.id)).balance.sessions, 3);
        t.sound();
      }
    } finally { await t.close(); }
  });
}
