// Opens a salon per currency. In a file of its own: Windows cannot replace a database that is still open.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { salon } = require('./helpers/prepaid.cjs');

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
