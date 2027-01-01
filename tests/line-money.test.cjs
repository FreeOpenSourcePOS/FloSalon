// What each line came to, in each way tax is worked out, with two currency digits and with none.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };

/** Sells a 100.55 service of tax type `a` twice with 1 off, and one of type `b`, then takes `discount` off the bill. */
async function sale(t, { country = 'US', settings = {}, types = ['exclusive', 'inclusive'], price = 100.55, discount = 10 }) {
  const app = await startApp({ country });
  t.after(() => app.close());
  app.db.upsertSettings(settings);
  const sql = app.db.getDatabase();
  const set = sql.prepare('UPDATE products SET price = ?, tax_type = ?, tax_rate = 10, tax_category_id = NULL WHERE id = ?');
  types.forEach((type, index) => set.run(price, type, `prod-${index + 1}`));
  const { order } = ok(await app.call('POST', '/orders', {
    items: [{ product_id: 'prod-1', quantity: 2, discount_amount: 1 }, { product_id: 'prod-2' }],
  }));
  const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
  if (discount) ok(await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'fixed', value: discount }));
  const lines = require('../dist/main/services/line-money').lineMoney(order.id);
  const total = sql.prepare('SELECT total, round_off, tax_amount FROM orders WHERE id = ?').get(order.id);
  return { lines, total, mode: JSON.parse(sql.prepare('SELECT tax_snapshot FROM orders WHERE id = ?').get(order.id).tax_snapshot ?? '{}').mode };
}

/** The lines add up to the bill before rounding, and each to its parts. */
function addUp({ lines, total }, digits) {
  const minor = (value) => Math.round(value * 10 ** digits);
  const sum = (key) => lines.reduce((all, line) => all + minor(line[key]), 0);
  assert.equal(sum('net'), minor(total.total) - minor(total.round_off));
  assert.equal(sum('tax'), minor(total.tax_amount));
  for (const line of lines) {
    assert.equal(minor(line.base), minor(line.net) - minor(line.tax));
    for (const key of ['net', 'tax', 'base']) assert.ok(Math.abs(line[key] * 10 ** digits - minor(line[key])) < 1e-6, `${key} ${line[key]}`);
  }
}

const figures = ({ lines }) => lines.map(({ net, tax, base }) => [net, tax, base]);

test('without a tax snapshot, the bill discount is shared and tax added on top comes after', async (t) => {
  const result = await sale(t, {});
  assert.equal(result.mode, undefined);
  // Lines of 200.10 and 100.55; the second keeps its tax inside its price.
  assert.deepEqual(figures(result), [[213.45, 20.01, 193.44], [97.21, 9.14, 88.07]]);
  addUp(result, 2);
});

test('a currency without digits splits into whole units', async (t) => {
  const result = await sale(t, { settings: { currency: 'JPY' }, price: 1005 });
  addUp(result, 0);
});

test('a registered Indian store without a tax pack uses the taxable value of each line', async (t) => {
  const result = await sale(t, { country: 'IN', settings: { tax_registered: 'true', state_code: '27' } });
  assert.equal(result.mode, 'own');
  addUp(result, 2);
  assert.ok(result.lines.every((line) => line.tax > 0));
});

// A test each: Windows cannot start a new salon while the last one's file is open.
for (const [name, settings] of [
  ['a composition dealer', { tax_registered: 'true', tax_scheme: 'composition' }],
  ['an unregistered store', { tax_registered: 'false' }],
]) {
  test(`${name} has no tax`, async (t) => {
    const result = await sale(t, { country: 'IN', settings });
    assert.ok(['composition', 'unregistered'].includes(result.mode), result.mode);
    assert.deepEqual(result.lines.map((line) => line.tax), [0, 0]);
    addUp(result, 2);
  });
}

test('with a tax pack the taxable value of each line is used', async (t) => {
  const app = await startApp({ country: 'IN' });
  t.after(() => app.close());
  app.db.upsertSettings({ tax_registered: 'true', state_code: '27', gstin: '27AAPFU0939F1ZV' });
  const pack = ok(await app.call('GET', '/tax-packs')).available[0];
  ok(await app.call('POST', '/tax-packs/activate', { id: pack.id, version: pack.version, acknowledged: true }));
  const { order } = ok(await app.call('POST', '/orders', { items: [{ product_id: 'prod-1' }, { product_id: 'prod-2' }] }));
  const sql = app.db.getDatabase();
  assert.equal(JSON.parse(sql.prepare('SELECT tax_snapshot FROM orders').get().tax_snapshot).mode, 'pack');
  const total = sql.prepare('SELECT total, round_off, tax_amount FROM orders WHERE id = ?').get(order.id);
  addUp({ lines: require('../dist/main/services/line-money').lineMoney(order.id), total }, 2);
});
