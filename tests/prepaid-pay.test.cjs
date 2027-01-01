// Commission, tips and points on prepaid work: docs/design/repeat-visits.md 2.2.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { salon } = require('./helpers/prepaid.cjs');

const inSalon = (options, work) => async () => {
  const s = await salon(options);
  try {
    s.sql("UPDATE products SET is_active = 0 WHERE kind = 'service'").run();
    const staff = [];
    for (const name of ['Nina', 'Tara']) staff.push((await s.call('POST', '/staff', { name })).staff.id);
    await s.call('PUT', '/pay/rules', { rule: { target: 'services', kind: 'percent', value: 10 } });
    await work(s, staff);
  } finally { await s.close(); }
};

const commission = (s, billId) => s.units(s.sql('SELECT COALESCE(SUM(amount), 0) AS n FROM commission_entries WHERE bill_id = ?').get(billId).n);
const refundLine = (s, bill, item, amount, method) => s.app.call('POST', '/refunds', {
  bill_id: bill.id, client_request_id: s.requestId(), reason: 'not_satisfied',
  lines: [{ order_item_id: item.id, quantity: 0, amount }], back: [{ method, amount }],
});

/** A package of 4 facials at 3200, list price 1000 each: 800 a session with tax. */
async function sold(s, timing) {
  const facial = await s.service();
  await s.call('PUT', '/prepaid/settings', { tax_when_package: timing });
  const plan = await s.plan({ price: 3200, groups: [{ service_ids: [facial.id], sessions: 4 }] });
  const client = await s.client();
  return { facial, client, held: await s.sellPlan(plan, client) };
}

for (const [currency, digits] of [['INR', 2], ['KWD', 3], ['JPY', 0]]) {
  for (const timing of ['sale', 'use']) {
    for (const basis of ['paid_value', 'list_price']) {
      test(`commission on a session is on its ${basis}, taxed at ${timing}, in ${currency}, and comes back with it`, inSalon({ currency }, async (s, [nina]) => {
        const { facial, client, held } = await sold(s, timing);
        assert.equal(commission(s, held.bill.id), 0, 'the sale earns none');
        await s.call('PUT', '/prepaid/settings', { commission_prepaid: basis });
        const { bill, items } = await s.sale([{ ...s.use(facial, held), performed_by_user_id: nina }], client);
        const base = (basis === 'list_price' ? 1000 : 800) * 100 / 105;
        assert.ok(Math.abs(commission(s, bill.id) - s.units(Number((base / 10).toFixed(digits)))) <= 1, `${commission(s, bill.id)}`);

        if (timing === 'use') {
          s.ok(await refundLine(s, bill, items[0], s.sql('SELECT total FROM order_items WHERE id = ?').get(items[0].id).total, 'prepaid_package'));
        } else {
          s.ok(await s.action(held, 'give-back', {
            version: (await s.holding(held.id)).version, order_item_id: items[0].id, reason: 'redo', client_request_id: s.requestId(),
          }));
        }
        assert.equal(commission(s, bill.id), 0);
        s.sound();
      }));
    }
  }
}

test('a tip is split by the value of the work, covered or paid', inSalon({}, async (s, [nina, tara]) => {
  const { facial, client, held } = await sold(s, 'sale');
  const other = await s.service({ name: 'Massage', price: 800 });
  const order = await s.order([{ ...s.use(facial, held), performed_by_user_id: nina }, { product_id: other.id, quantity: 1, performed_by_user_id: tara }], client);
  const bill = await s.bill(order);
  s.ok(await s.pay(bill, { method: 'card', tip: 100 }));
  const tips = s.sql('SELECT staff_id, amount FROM tip_entries WHERE bill_id = ?').all(bill.id);
  assert.deepEqual(new Map(tips.map((row) => [row.staff_id, row.amount])), new Map([[nina, 50], [tara, 50]]));
}));

test('points are earned on money only: not on covered work or a voucher sale, and on work paid by voucher', inSalon({}, async (s) => {
  await s.call('PUT', '/settings/loyalty', { loyalty_enabled: true, loyalty_points_per_rs: 0.1, loyalty_redeem_value: 1, loyalty_expiry_days: 365 });
  const points = (billId) => s.sql("SELECT COALESCE(SUM(points), 0) AS n FROM loyalty_ledger WHERE bill_id = ? AND reason = 'earn'").get(billId).n;
  const { facial, client, held } = await sold(s, 'sale');
  assert.equal(points(held.bill.id), 320);
  assert.equal(points((await s.sale([s.use(facial, held)], client)).bill.id), 0);

  const voucher = await s.sellVoucher(1000, client);
  assert.equal(points(voucher.bill.id), 0);
  const spent = await s.sale([{ product_id: facial.id, quantity: 1 }], client, { method: 'prepaid_voucher', code: voucher.code });
  assert.equal(points(spent.bill.id), 100);
}));

test('work paid by a package earns no points', inSalon({}, async (s) => {
  await s.call('PUT', '/settings/loyalty', { loyalty_enabled: true, loyalty_points_per_rs: 0.1, loyalty_redeem_value: 1, loyalty_expiry_days: 365 });
  const { facial, client, held } = await sold(s, 'use');
  const { bill } = await s.sale([s.use(facial, held)], client);
  assert.equal(s.sql("SELECT COALESCE(SUM(points), 0) AS n FROM loyalty_ledger WHERE bill_id = ?").get(bill.id).n, 0);
}));
