// Faults found by the independent check of the prepaid engine, one test each (docs/design/repeat-visits.md 2 to 7).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { salon } = require('./helpers/prepaid.cjs');

const inSalon = (options, work) => async () => {
  const s = await salon(options);
  try { await work(s, await s.service()); } finally { await s.close(); }
};

const facials = (s, facial, values = {}) => s.plan({ price: 3000, groups: [{ service_ids: [facial.id], sessions: 3 }], ...values });
const sale = (plan) => ({ product_id: plan.product_id, quantity: 1, sale: { plan_id: plan.id } });
const report = async (s) => {
  const { today } = require('../dist/main/services/store-context').storeContext();
  return (await s.call('GET', `/reports/prepaid?from=${today}&to=${today}`)).days[0];
};

test('the part of a membership fee that is not sessions is earned when it is paid', inSalon({}, async (s, facial) => {
  const gold = await s.plan({ kind: 'membership', name: 'Gold', price: 2500, services_percent: 10,
    groups: [{ service_ids: [facial.id], sessions: 2 }] });
  await s.sellPlan(gold, await s.client());
  const day = await report(s);
  assert.deepEqual([day.received, day.paid_in_advance, day.earned], [2500, 2000, 500]);
}));

test('points cannot be left paying for a package when the rest of the bill goes', inSalon({}, async (s, facial) => {
  s.app.db.upsertSettings({ loyalty_enabled: 'true', loyalty_redeem_value: '1' });
  const client = await s.client();
  await s.call('POST', `/customers/${client}/points`, { points: 5000, reason: 'welcome' });
  const order = await s.order([sale(await facials(s, facial)), { product_id: facial.id, quantity: 1 }], client);
  const bill = await s.bill(order);
  s.ok(await s.pay(bill, { method: 'wallet', amount: 1000 }));
  const service = s.items(order.id)[1];
  const cancelled = await s.app.call('PATCH', `/order-items/${order.id}/items/${service.id}/cancel`, {});
  assert.equal(cancelled.status, 409, JSON.stringify(cancelled.body));
  assert.equal(s.billRow(bill.id).total, 4000);
}));

test('money already given back cannot be turned into points', inSalon({}, async (s, facial) => {
  s.app.db.upsertSettings({ loyalty_enabled: 'true', loyalty_redeem_value: '1' });
  const client = await s.client();
  await s.call('POST', `/customers/${client}/points`, { points: 5000, reason: 'welcome' });
  const order = await s.order([{ product_id: facial.id, quantity: 1 }], client);
  const bill = await s.bill(order);
  s.ok(await s.pay(bill, { amount: 400 }));
  s.ok(await s.pay(bill, { method: 'card' }));
  // The owner gives the whole bill back by card, so the cash payment is spent too.
  await s.call('POST', '/refunds', {
    bill_id: bill.id, client_request_id: s.requestId(), reason: 'not_satisfied',
    lines: [{ order_item_id: s.items(order.id)[0].id, quantity: 1, amount: 1000 }], back: [{ method: 'card', amount: 1000 }],
  });
  const cash = s.sql("SELECT id FROM payments WHERE bill_id = ? AND method = 'cash'").get(bill.id);
  const res = await s.app.call('POST', `/bills/${bill.id}/payments/${cash.id}/correct`, { method: 'wallet', reason: 'wrong' });
  assert.equal(res.status, 409, JSON.stringify(res.body));
}));

test('"Check balance" finds nothing wrong after a sale and use on one ticket, paid or cancelled', inSalon({}, async (s, facial) => {
  const plan = await facials(s, facial);
  const client = await s.client();
  for (const paid of [true, false]) {
    const order = await s.order([sale(plan)], client);
    const id = s.items(order.id)[0].prepaid_id;
    await s.call('POST', `/orders/${order.id}/items`, { items: [s.use(facial, { id })] });
    if (paid) s.ok(await s.pay(await s.bill(order)));
    else await s.call('PATCH', `/orders/${order.id}/status`, { status: 'cancelled', reason: 'went home' });
    assert.deepEqual((await s.call('POST', `/prepaid/${id}/check`, {})).problems, []);
  }
}));

test('commission on a line partly covered by two vouchers goes back to the last unit', inSalon({ currency: 'JPY' }, async (s) => {
  await s.call('PUT', '/prepaid/settings', { tax_when_voucher: 'sale' });
  await s.signIn('stylist');
  const stylist = s.sql("SELECT id FROM users WHERE role = 'stylist'").get().id;
  const goods = await s.service({ name: 'Shampoo', kind: 'retail', price: 1500 });
  await s.call('PUT', '/pay/rules', { rule: { target: 'products', kind: 'fixed', value: 150 } });
  const vouchers = [await s.sellVoucher(1104), await s.sellVoucher(764)];
  const order = await s.order([{ product_id: goods.id, quantity: 2, performed_by_user_id: stylist }]);
  let bill = await s.bill(order);
  for (const held of vouchers) s.ok(await s.pay(bill, { method: 'prepaid_voucher', code: held.code }));
  s.ok(await s.pay(bill));
  bill = s.billRow(bill.id);
  const item = s.items(order.id)[0];
  await s.call('POST', '/refunds', {
    bill_id: bill.id, client_request_id: s.requestId(), reason: 'not_satisfied',
    lines: [{ order_item_id: item.id, quantity: 2, amount: bill.total }], back: [{ method: 'cash', amount: bill.total }],
  });
  for (const held of vouchers) {
    const { version } = await s.holding(held.id);
    s.ok(await s.action(held, 'give-back', { version, order_item_id: item.id, reason: 'returned', client_request_id: s.requestId() }));
  }
  assert.equal(s.sql('SELECT SUM(amount) AS n FROM commission_entries WHERE bill_id = ?').get(bill.id).n, 0);
}));

test('months from a date run to the day before it, or to the end of a month without that date', () => {
  const { lastDay } = require('../dist/main/services/prepaid');
  assert.deepEqual([
    lastDay('2027-01-01', 1, 'month'), lastDay('2027-01-31', 1, 'month'), lastDay('2027-01-29', 1, 'month'),
    lastDay('2027-01-28', 1, 'month'), lastDay('2027-03-31', 1, 'month'), lastDay('2027-03-31', 6, 'month'),
    lastDay('2028-01-31', 1, 'month'), lastDay('2028-02-29', 12, 'month'),
  ], ['2027-01-31', '2027-02-28', '2027-02-28', '2027-02-27', '2027-04-30', '2027-09-30', '2028-02-29', '2029-02-28']);
});

test('a renewal gives no sessions before it starts', inSalon({}, async (s, facial) => {
  const gold = await s.plan({ kind: 'membership', name: 'Gold', price: 2000, groups: [{ service_ids: [facial.id], sessions: 2 }] });
  const client = await s.client();
  await s.sellPlan(gold, client);
  const order = await s.order([sale(gold)], client);
  const id = s.items(order.id)[0].prepaid_id;
  const use = () => s.app.call('POST', `/orders/${order.id}/items`, { items: [s.use(facial, { id })] });
  assert.equal((await use()).body.code, 'not_active', 'on the ticket that sells it');
  s.ok(await s.pay(await s.bill(order)));
  const renewal = await s.holding(id);
  const next = await s.order([{ product_id: facial.id, quantity: 1 }], client);
  const res = await s.app.call('PUT', `/orders/${next.id}/items/${s.items(next.id)[0].id}/prepaid`, { prepaid_id: renewal.id, group: 0 });
  assert.equal(res.body.code, 'not_active', JSON.stringify(res.body));
}));

test('the catalogue rows of plans and vouchers are not offered for commission rules', inSalon({}, async (s, facial) => {
  const plan = await facials(s, facial);
  const voucher = (await s.call('GET', '/prepaid/plans')).voucher_product_id;
  const offered = (await s.call('GET', '/pay/rules')).products.map((product) => product.id);
  assert.ok(offered.includes(facial.id));
  assert.ok(!offered.includes(plan.product_id) && !offered.includes(voucher));
}));

test('on a group ticket each client uses their own package, and loses it when their booking changes hands', inSalon({}, async (s) => {
  await s.signIn('stylist');
  const facial = await s.service({ name: 'Timed', service_duration_minutes: 30 });
  const plan = await facials(s, facial);
  const [mother, child, other] = [await s.client('Rhea'), await s.client('Kid'), await s.client('Else')];
  const held = [await s.sellPlan(plan, mother), await s.sellPlan(plan, child)];
  const book = async (values) => (await s.call('POST', '/appointments', {
    lines: [{ service_id: facial.id, staff_id: 'any', starts_at: '2027-05-10T10:00' }], book_anyway: true, ...values,
  })).appointment;
  const first = await book({ customer_name: 'Rhea', customer_id: mother });
  const second = await book({ customer_name: 'Kid', customer_id: child, group_with: first.id, one_ticket: true });
  const { order } = await s.call('POST', `/appointments/${first.id}/checkout`, {});
  const items = s.items(order.id);
  for (const [index, item] of items.entries()) {
    await s.call('PUT', `/orders/${order.id}/items/${item.id}/prepaid`, { prepaid_id: held[index].id, group: 0 });
  }
  assert.equal((await s.holding(held[1].id)).balance.sessions, 2);

  const { appointments } = await s.call('GET', '/appointments?q=Kid');
  const now = appointments.find((visit) => visit.id === second.id);
  await s.call('PUT', `/appointments/${second.id}`, { version: now.version, book_anyway: true, customer_id: other, customer_name: 'Else' });
  assert.equal((await s.holding(held[1].id)).balance.sessions, 3);
  assert.equal((await s.holding(held[0].id)).balance.sessions, 2);
}));

test('a client is not erased while their package is on someone else\'s unpaid ticket, nor asked to renew afterwards', inSalon({}, async (s, facial) => {
  const [holder, friend] = [await s.client('Holder'), await s.client('Friend')];
  const held = await s.sellPlan(await facials(s, facial), holder);
  await s.call('POST', `/prepaid/${held.id}/people`, { version: (await s.holding(held.id)).version, customer_ids: [friend] });
  const order = await s.order([s.use(facial, held)], friend);
  const refused = await s.app.call('DELETE', `/customers/${holder}`, { cancel_balances: true });
  assert.equal(refused.body.code, 'unpaid_ticket', JSON.stringify(refused.body));

  await s.call('PATCH', `/orders/${order.id}/status`, { status: 'cancelled', reason: 'went home' });
  const club = await s.plan({ kind: 'membership', name: 'Club', price: 500, valid_count: 7, valid_unit: 'day', services_percent: 10, groups: [] });
  await s.sellPlan(club, holder);
  assert.equal((await s.call('GET', '/prepaid/renewals')).ending.length, 1);
  await s.call('DELETE', `/customers/${holder}`, { cancel_balances: true });
  assert.deepEqual(await s.call('GET', '/prepaid/renewals'), { ending: [], ended: [] });
}));

test('a whole voucher code is in no log, no list or refusal for someone who may not change it', inSalon({}, async (s) => {
  let held = await s.sellVoucher(1000);
  const codes = [held.code];
  held = (await s.call('POST', `/prepaid/${held.id}/reissue`, { version: held.version, reason: 'lost' })).holding;
  codes.push(held.code);
  s.ok(await s.action(held, 'adjust', { version: held.version, amount: -100, reason: 'count', client_request_id: s.requestId() }));
  const cashier = await s.signIn('cashier');
  const seen = [
    (await s.app.call('GET', '/prepaid', undefined, cashier)).body,
    (await s.app.call('GET', `/prepaid/${held.id}`, undefined, cashier)).body,
    (await s.action(held, 'adjust', { version: 0, amount: 1, reason: 'x', client_request_id: s.requestId() }, cashier)).body,
    s.sql('SELECT * FROM audit_log').all(),
    s.sql('SELECT * FROM prepaid_entries').all(),
    s.sql('SELECT payment_details FROM bills').all(),
  ];
  for (const code of codes) {
    for (const form of [code, code.replaceAll('-', '')]) assert.ok(!JSON.stringify(seen).includes(form), form);
  }
}));
