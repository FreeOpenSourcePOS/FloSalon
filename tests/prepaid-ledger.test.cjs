// Plans, settings and the prepaid ledger: docs/design/repeat-visits.md 2, 3 and 6.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { salon } = require('./helpers/prepaid.cjs');

const inSalon = (options, work) => async () => {
  const s = await salon(options);
  try { await work(s); } finally { await s.close(); }
};

test('plans are checked, logged in words, and their catalogue rows stay hidden', inSalon({}, async (s) => {
  const facial = await s.service();
  const colour = await s.service({ name: 'Colour', price: 2000, tax_rate: 5 });
  const plan = await s.plan({ groups: [{ service_ids: [facial.id, colour.id], sessions: 6 }] });
  assert.equal((await s.call('GET', '/prepaid/plans?kind=package')).plans.length, 1);

  const bad = await s.app.call('POST', '/prepaid/plans', { kind: 'package', name: 'Empty', price: 10, valid_count: null, valid_unit: null, groups: [] });
  assert.equal(bad.status, 400);

  assert.equal((await s.call('GET', '/products')).products.some((row) => row.id === plan.product_id), false);
  for (const [method, path] of [['GET', ''], ['PUT', ''], ['DELETE', '']]) {
    assert.equal((await s.app.call(method, `/products/${plan.product_id}${path}`, method === 'PUT' ? { price: 1 } : undefined)).status, 404);
  }

  await s.call('PUT', `/prepaid/plans/${plan.id}`, { ...plan, price: 6000 });
  const rows = (await s.call('GET', '/audit?limit=50')).entries.filter((row) => row.action === 'plan.saved');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.subject === 'Six facials'));
  assert.ok(JSON.stringify(rows).includes('6 × Colour, Facial') || JSON.stringify(rows).includes('6 × Facial, Colour'));
}));

test('the owner chooses when tax is charged, within what the prices allow', inSalon({}, async (s) => {
  // Only the services made here, whose prices include tax.
  s.sql("UPDATE products SET is_active = 0 WHERE kind = 'service'").run();
  await s.service();
  assert.deepEqual((await s.call('GET', '/prepaid/settings')).tax.package, { timing: 'sale', from: 'fallback' });
  await s.call('POST', '/tax-packs/activate', { id: 'salon-in', version: '1.2.0', acknowledged: true });
  const start = await s.call('GET', '/prepaid/settings');
  assert.deepEqual(start.tax.package, { timing: 'sale', from: 'pack' });
  assert.deepEqual(start.tax.voucher, { timing: 'use', from: 'pack' });
  const saved = await s.call('PUT', '/prepaid/settings', { tax_when_package: 'use', renewal_reminder_days: 7, voucher_terms: ' One visit ' });
  assert.deepEqual(saved.tax.package, { timing: 'use', from: 'setting' });
  assert.equal(saved.settings.voucher_terms, 'One visit');
  assert.equal((await s.app.call('PUT', '/prepaid/settings', { renewal_reminder_days: -1 })).status, 400);

  await s.service({ name: 'Colour', tax_type: 'exclusive' });
  assert.equal((await s.app.call('PUT', '/prepaid/settings', { tax_when_voucher: 'sale' })).status, 400);
  const cashier = await s.signIn('cashier');
  assert.equal((await s.app.call('PUT', '/prepaid/settings', { renewal_reminder_days: 3 }, cashier)).status, 403);
}));

for (const [currency, price] of [['INR', 1000], ['KWD', 10], ['JPY', 1000]]) {
  test(`a price split over groups and sessions adds up to the minor unit in ${currency}`, inSalon({ currency }, async (s) => {
    const facial = await s.service({ price: 333 });
    const wash = await s.service({ name: 'Wash', price: 111 });
    const plan = await s.plan({ price, groups: [{ service_ids: [facial.id], sessions: 3 }, { service_ids: [wash.id], sessions: 4 }] });
    const client = await s.client();
    const held = await s.sellPlan(plan, client);
    assert.equal(s.units(held.balance.amount), s.units(held.bill.total));
    assert.equal(s.units(held.groups[0].value_left) + s.units(held.groups[1].value_left), s.units(held.bill.total));

    for (let n = 0; n < 3; n++) await s.sale([s.use(facial, held, 0)], client);
    for (let n = 0; n < 4; n++) await s.sale([s.use(wash, held, 1)], client);
    const done = await s.holding(held.id);
    assert.deepEqual(done.balance, { sessions: 0, amount: 0 });
    assert.equal(s.entries(held.id).reduce((all, row) => all + s.units(row.base), 0), 0);
    assert.equal((await s.app.call('POST', '/orders', { items: [s.use(facial, held)], customer_id: client })).body.code, 'not_enough');
    s.sound();
  }));
}

test('nothing past its last day can be used', inSalon({}, async (s) => {
  const facial = await s.service();
  const plan = await s.plan({ groups: [{ service_ids: [facial.id], sessions: 2 }] });
  const client = await s.client();
  const held = await s.sellPlan(plan, client);
  const voucher = await s.sellVoucher(500);
  s.sql("UPDATE prepaid SET ends_on = '2000-01-01'").run();
  assert.equal((await s.app.call('POST', '/orders', { items: [s.use(facial, held)], customer_id: client })).body.code, 'expired');
  const bill = await s.bill(await s.order([{ product_id: facial.id, quantity: 1 }]));
  assert.equal((await s.pay(bill, { method: 'prepaid_voucher', code: voucher.code })).body.code, 'expired');
  assert.equal((await s.holding(held.id)).expired, true);
}));

test('the last session goes to one desk, and a request sent again changes nothing', inSalon({}, async (s) => {
  const facial = await s.service();
  const plan = await s.plan({ groups: [{ service_ids: [facial.id], sessions: 1 }], price: 900 });
  const client = await s.client();
  const held = await s.sellPlan(plan, client);

  const both = await Promise.all([0, 1].map(() => s.app.call('POST', '/orders', { items: [s.use(facial, held)], customer_id: client })));
  assert.deepEqual(both.map((res) => res.status).sort(), [201, 409]);
  s.sound();

  const version = (await s.holding(held.id)).version;
  const body = { version, group: 0, sessions: 2, reason: 'goodwill', client_request_id: s.requestId() };
  s.ok(await s.action(held, 'adjust', body));
  s.ok(await s.action(held, 'adjust', body));
  assert.equal((await s.holding(held.id)).balance.sessions, 2);
  const stale = await s.action(held, 'adjust', { ...body, client_request_id: s.requestId() });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'stale');
  assert.equal(stale.body.current.id, held.id);
  const tooMany = await s.action(held, 'adjust', { ...body, version: stale.body.current.version, sessions: -3, client_request_id: s.requestId() });
  assert.equal(tooMany.body.code, 'not_enough');
  s.sound();

  const checked = s.ok(await s.action(held, 'check'));
  assert.deepEqual(checked.problems, []);
}));
