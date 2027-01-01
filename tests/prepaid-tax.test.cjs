// When tax is charged on a package: at the sale or at each use, with a tax pack, own rates and stored rates.
// docs/design/repeat-visits.md 2.1 and 6.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { salon } = require('./helpers/prepaid.cjs');

const MODES = {
  own: { options: {} },
  pack: { options: {}, setup: (s) => s.call('POST', '/tax-packs/activate', { id: 'salon-in', version: '1.2.0', acknowledged: true }) },
  'stored rates KWD': { options: { currency: 'KWD', country: 'KW' }, price: 10.5 },
  'stored rates JPY': { options: { currency: 'JPY', country: 'JP' }, price: 1050 },
  'own rates INR paise': { options: {}, price: 1000.4 },
};

for (const [mode, { options, setup, price = 1000 }] of Object.entries(MODES)) {
  for (const tax_type of ['inclusive', 'exclusive']) {
    for (const timing of ['sale', 'use']) {
      test(`${mode}, ${tax_type} prices, tax at ${timing}: money and tax come to the price once`, async () => {
        const s = await salon(options);
        try {
          await setup?.(s);
          s.sql("UPDATE products SET is_active = 0 WHERE kind = 'service'").run();
          const facial = await s.service({ price, tax_type, tax_rate: 5 });
          const saved = await s.app.call('PUT', '/prepaid/settings', { tax_when_package: timing });
          // Tax on use needs prices that include it.
          assert.equal(saved.status, timing === 'use' && tax_type === 'exclusive' ? 400 : 200);
          const taxedAt = saved.status === 200 ? timing : 'sale';

          // What one visit costs without a package.
          const plain = await s.sale([{ product_id: facial.id, quantity: 1 }]);

          const plan = await s.plan({ price: price * 2.5, groups: [{ service_ids: [facial.id], sessions: 3 }] });
          const client = await s.client();
          const held = await s.sellPlan(plan, client);
          assert.equal(held.tax_at, taxedAt);
          const sale = held.bill;
          if (taxedAt === 'use') assert.equal(s.units(sale.tax_amount), 0);
          else assert.ok(sale.tax_amount > 0);
          // Session values are not rounded to whole units; the bill may be.
          assert.equal(s.units(held.balance.amount), s.units(sale.total - sale.round_off));

          const uses = [];
          for (let n = 0; n < 3; n++) {
            const used = await s.sale([s.use(facial, held)], client);
            uses.push(used);
            const rows = s.sql('SELECT method, amount FROM payments WHERE bill_id = ?').all(used.bill.id);
            const money = rows.filter((row) => row.method !== 'prepaid_package').reduce((all, row) => all + s.units(row.amount), 0);
            assert.equal(money, 0, 'nothing is asked of the client');
            assert.equal(used.bill.payment_status, 'paid');
            if (taxedAt === 'sale') {
              assert.equal(s.units(used.bill.total), 0);
              assert.equal(s.units(used.bill.tax_amount), 0);
            } else {
              assert.equal(rows.reduce((all, row) => all + s.units(row.amount), 0), s.units(used.bill.total));
              assert.ok(used.bill.tax_amount > 0 && used.bill.tax_amount < plain.bill.tax_amount);
            }
            assert.deepEqual(s.entries(held.id).filter((row) => row.order_item_id === used.items[0].id).map((row) => row.bill_id), [used.bill.id]);
          }

          const done = await s.holding(held.id);
          assert.deepEqual(done.balance, { sessions: 0, amount: 0 });
          if (taxedAt === 'use') {
            // Three sessions taxed one by one come to the tax inside the price, give or take a minor unit each.
            const tax = uses.reduce((all, one) => all + s.units(one.bill.tax_amount), 0);
            assert.ok(Math.abs(tax - s.units(price * 2.5 * 5 / 105)) <= 3, `${tax}`);
          }
          s.sound();
        } finally { await s.close(); }
      });
    }
  }
}
