const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { renderReceipt } = require('../dist/main/printers/receipt');
const { generateBillNumber, storeContext } = require('../dist/main/services/store-context');
const labels = require('../dist/main/printers/receipt-labels.json');

let app;
before(async () => { app = await startApp(); });
after(() => app.close());

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const set = (values) => app.db.upsertSettings(values);
const sql = (query) => app.db.getDatabase().prepare(query);
const product = async (fields) => ok(await app.call('POST', '/products', { name: 'Item', price: 1000, ...fields })).product;
const order = async (items, extra) => ok(await app.call('POST', '/orders', { items, ...extra })).order;
const billFor = async (id) => ok(await app.call('POST', '/bills/generate', { order_id: id })).bill;
const discount = async (bill, type, value) => ok(await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type, value })).bill;
const activate = (version = '1.1.0') => app.call('POST', '/tax-packs/activate', { id: 'salon-in', version });
const deactivate = () => app.call('POST', '/tax-packs/deactivate');

/** An Indian store in state 29. */
const india = (extra = {}) => set({ country: 'IN', currency: 'INR', tax_registered: 'true', tax_scheme: 'regular', state_code: '29', gstin: '29AAAAA0000A1Z5', ...extra });
let phones = 0;
const customer = async (fields = {}) => {
  phones += 1;
  const { customer: created } = ok(await app.call('POST', '/customers', { name: 'Meera', phone: `98000000${String(10 + phones)}` }));
  set({});
  sql('UPDATE customers SET gstin = ?, customer_state_code = ? WHERE id = ?').run(fields.gstin ?? null, fields.state ?? null, created.id);
  return sql('SELECT * FROM customers WHERE id = ?').get(created.id);
};
const titles = (bill) => Object.fromEntries(JSON.parse(bill.tax_breakdown).map((line) => [`${line.title} ${line.rate}`, line.amount]));

function receipt(billId, { columns, settings = {}, image } = {}) {
  const bill = sql('SELECT * FROM bills WHERE id = ?').get(billId);
  const rendered = renderReceipt({
    bill, order: sql('SELECT * FROM orders WHERE id = ?').get(bill.order_id),
    items: sql("SELECT * FROM order_items WHERE order_id = ? AND status != 'cancelled' ORDER BY id").all(bill.order_id),
    customer: bill.customer_id ? sql('SELECT * FROM customers WHERE id = ?').get(bill.customer_id) : null,
    staff: {}, settings: { ...app.db.getAllSettings(), ...settings }, latin: true, image,
  });
  return rendered.lines.map((line) => `${line.text}|${line.right ?? ''}`.replace(/[\u2066\u2067\u2069]/g, ''));
}

test('1: bill numbers fit in 16 characters and carry on from the old form on the day of the update', async () => {
  const day = storeContext().today.replace(/-/g, '');
  const { lastInsertRowid: orderId } = sql("INSERT INTO orders (order_number) VALUES ('T-numbers')").run();
  const insert = (number) => sql('INSERT INTO bills (bill_number, order_id) VALUES (?, ?)').run(number, orderId);
  insert(`INV-${day}-0007`); // numbered by the previous version, today
  assert.equal(generateBillNumber(), `INV-${day.slice(2)}-0008`);
  insert(`INV-${day.slice(2)}-0008`);
  assert.equal(generateBillNumber(), `INV-${day.slice(2)}-0009`);
  insert(`INV-${day.slice(2)}-9999`);
  const past = generateBillNumber();
  assert.equal(past, `INV-${day.slice(2)}-10000`);
  assert.equal(past.length, 16);
  insert(past);
  assert.equal(generateBillNumber(), `INV-${day.slice(2)}-10001`);
  assert.equal(sql('SELECT bill_number FROM bills WHERE order_id = ? ORDER BY id').get(orderId).bill_number, `INV-${day}-0007`);
  sql('DELETE FROM bills WHERE order_id = ?').run(orderId);
  sql('DELETE FROM orders WHERE id = ?').run(orderId);
});

test('7: new databases put the sample shampoo and conditioner in their categories', async () => {
  const category = (id) => sql('SELECT tax_category_id c FROM products WHERE id = ?').get(id).c;
  assert.deepEqual([category('prod-11'), category('prod-12')], ['shampoo_oil', 'cosmetics']);
  // Under rules without these categories the product can still be edited.
  set({ country: 'AE' });
  ok(await app.call('PUT', '/tax-packs/manual', { inclusive: false, categories: [{ label: 'VAT', components: [{ label: 'VAT', rate: 5 }] }], default_service_index: 0, default_product_index: 0 }));
  ok(await app.call('PUT', '/products/prod-11', { name: 'Shampoo', tax_category_id: 'shampoo_oil' }));
  ok(await deactivate());
});

test('2: a composition dealer charges no tax, with a pack or without, and only in India', async () => {
  india({ tax_scheme: 'composition' });
  const cut = await product({ tax_type: 'exclusive', tax_rate: 18 });
  for (const turnOn of [activate, deactivate]) {
    ok(await turnOn());
    const open = await order([{ product_id: cut.id, quantity: 2, discount_amount: 100 }]);
    assert.deepEqual([open.tax_amount, open.total], [0, 1900]);
    assert.equal(JSON.parse(open.tax_snapshot).mode, 'composition');
    const bill = await billFor(open.id);
    const text = receipt(bill.id);
    assert.ok(text[0].startsWith('Bill of Supply|'));
    assert.ok(text[1].startsWith('Composition taxable person, not eligible to collect tax on supplies|'));
    assert.ok(text.some((line) => line.startsWith('GSTIN: 29AAAAA0000A1Z5|')), 'GSTIN although bill_show_gstn is off');
    assert.ok(!text.some((line) => /CGST|SGST|Taxable value/.test(line)));
    // Leaving the scheme does not tax the open order.
    india();
    const more = ok(await app.call('POST', `/orders/${open.id}/items`, { items: [{ product_id: cut.id }] })).order;
    assert.deepEqual([more.tax_amount, more.total], [0, 2900]);
    india({ tax_scheme: 'composition' });
  }
  set({ country: 'AE' });
  assert.equal(ok(await app.call('GET', '/settings/tax')).tax_scheme, 'regular');
  assert.equal((await app.call('PUT', '/settings/tax', { tax_scheme: 'composition' })).status, 400);
  assert.equal((await order([{ product_id: cut.id }])).tax_amount, 180);
  india();
});

test('3: without a pack an unregistered store charges nothing and a registered one the product rate', async () => {
  india({ tax_registered: 'false' });
  ok(await deactivate());
  const retail = await product({ kind: 'retail', tax_type: 'exclusive', tax_rate: 18 });
  const cut = await product({ price: 500, tax_type: 'exclusive', tax_rate: 5 });
  const free = await product({ price: 100 });
  const unregistered = await order([{ product_id: retail.id }]);
  assert.deepEqual([unregistered.tax_amount, unregistered.total], [0, 1000]);
  assert.equal(ok(await app.call('GET', '/tax-packs')).needs_pack, false);
  const plain = receipt((await billFor(unregistered.id)).id);
  assert.ok(!plain.some((line) => /Tax Invoice|Bill of Supply|GSTIN/.test(line)));

  india();
  assert.equal(ok(await app.call('GET', '/tax-packs')).needs_pack, true);
  const open = await order([{ product_id: retail.id }, { product_id: cut.id }, { product_id: free.id }]);
  // 18% of 1000 and 5% of 500.
  assert.deepEqual([open.subtotal, open.tax_amount, open.total], [1600, 205, 1805]);
  const bill = await billFor(open.id);
  // 10% off the bill comes off before tax: 18% of 900 and 5% of 450.
  const less = await discount(bill, 'percentage', 10);
  assert.deepEqual([less.discount_amount, less.tax_amount, less.round_off, less.total], [160, 184.5, 0.5, 1625]);
  assert.deepEqual(titles(less), { 'CGST 9': 81, 'SGST 9': 81, 'CGST 2.5': 11.25, 'SGST 2.5': 11.25 });
  const text = receipt(bill.id);
  assert.ok(text[0].startsWith('Invoice-cum-Bill of Supply|'));
  for (const row of ['Taxable value 18%|900.00', 'CGST 9%|81.00', 'Taxable value 5%|450.00', 'SGST 2.5%|11.25', 'Value without tax|90.00']) {
    assert.ok(text.includes(row), `${row}\n${text.join('\n')}`);
  }
  // 900 + 450 + 90 + 184.50 + 0.50 = 1625
  // A changed product does not re-price the open order.
  ok(await app.call('PUT', `/products/${retail.id}`, { tax_rate: 28 }));
  assert.equal((await discount(bill, 'percentage', 0)).tax_amount, 205);
});

test('4: a service is taxed in the salon; goods keep IGST for a GSTIN from another state', async () => {
  india();
  const away = await customer({ gstin: '27AAAAA0000A1Z5', state: '27' });
  const cut = await product({ tax_type: 'exclusive', tax_rate: 5 });
  const serum = await product({ kind: 'retail', tax_type: 'exclusive', tax_rate: 18 });
  for (const turnOn of [deactivate, activate]) {
    ok(await turnOn());
    const sale = await order([{ product_id: cut.id }, { product_id: serum.id }], { customer_id: away.id });
    const bill = await billFor(sale.id);
    assert.deepEqual(titles(bill), { 'CGST 2.5': 25, 'SGST 2.5': 25, 'IGST 18': 180 });
    // Still so after the order is totalled again from its stored lines.
    assert.deepEqual(titles(await discount(bill, 'percentage', 50)), { 'CGST 2.5': 12.5, 'SGST 2.5': 12.5, 'IGST 18': 90 });
  }
});

test('5: HSN/SAC is optional, checked, and kept on the bill as it was sold', async () => {
  india();
  for (const bad of ['12', 'abcd', '123456789', 3305]) {
    assert.equal((await app.call('POST', '/products', { name: 'X', price: 1, hsn_sac: bad })).status, 400, String(bad));
  }
  const item = await product({ hsn_sac: '999721' });
  assert.equal(item.hsn_sac, '999721');
  assert.equal(ok(await app.call('PUT', `/products/${item.id}`, { name: 'Cut' })).product.hsn_sac, '999721');
  const sale = await order([{ product_id: item.id }]);
  assert.equal(ok(await app.call('PUT', `/products/${item.id}`, { hsn_sac: null })).product.hsn_sac, null);
  const bill = await billFor(sale.id);
  assert.ok(receipt(bill.id).some((line) => line.includes('HSN/SAC 999721, GST 5%')));
  const exported = ok(await app.call('GET', '/db/export')).data;
  assert.ok(exported.products.every((row) => 'hsn_sac' in row));
});

test('5 and 6: inclusive and exclusive lines with discounts add up exactly on a tax invoice', async () => {
  india();
  ok(await activate());
  const buyer = await customer({ gstin: '29BBBBB0000B1Z5', state: '29' });
  const cut = await product({ name: 'Cut', price: 499.5 });
  const mrp = await product({ name: 'Serum MRP', price: 599, kind: 'retail', tax_type: 'inclusive', hsn_sac: '3305' });
  const sale = await order([{ product_id: cut.id, quantity: 2 }, { product_id: mrp.id, discount_amount: 99 }], { customer_id: buyer.id });
  // Services 999.00 + 5% (24.98 twice) = 49.96 on top; goods 500.00 with 18% inside (38.14 twice) = 76.28.
  assert.deepEqual([sale.subtotal, sale.tax_amount, sale.total], [1499, 126.24, 1549]);
  const bill = await billFor(sale.id);
  const text = receipt(bill.id);
  assert.ok(text[0].startsWith('Tax Invoice|'));
  for (const row of ['Customer: Meera|', `Phone: ${buyer.phone}|`, 'GSTIN: 29BBBBB0000B1Z5|', 'GSTIN: 29AAAAA0000A1Z5|',
    'Taxable value 18%|423.72', 'CGST 9%|38.14', 'SGST 9%|38.14', 'Taxable value 5%|999.00', 'CGST 2.5%|24.98', 'Round off|0.04']) {
    assert.ok(text.includes(row), `${row}\n${text.join('\n')}`);
  }
  assert.equal((423.72 + 38.14 * 2 + 999 + 24.98 * 2 + 0.04).toFixed(2), '1549.00');
});

test('6: the receipt prints in every language and width, and stays as it was outside India', async () => {
  india();
  ok(await activate());
  const buyer = await customer({ gstin: '29CCCCC0000C1Z5', state: '29' });
  const item = await product({ hsn_sac: '999721' });
  const bill = await billFor((await order([{ product_id: item.id }], { customer_id: buyer.id })).id);
  const { buildEscPos } = require('../dist/main/printers/escpos');
  for (const language of Object.keys(labels)) {
    for (const image of [false, true]) {
      const text = receipt(bill.id, { settings: { language }, image });
      assert.ok(text.length > 10 && !text.join('').includes('undefined') && !text.join('').includes('{'), language);
    }
    for (const columns of [32, 42, 48]) {
      const bytes = buildEscPos(renderReceipt({
        bill, order: {}, items: [], customer: buyer, staff: {}, settings: { ...app.db.getAllSettings(), language }, latin: true,
      }).lines, { columns, latin: true, cut: 'none' });
      assert.ok(bytes.length > 0);
    }
  }
  const abroad = receipt(bill.id, { settings: { country: 'AE' } });
  assert.ok(!abroad.some((line) => /Tax Invoice|HSN|Customer|Taxable value|GSTIN/.test(line)));
});

test('8: the newest version is offered but never replaces 1.0.0 by itself', async () => {
  india();
  sql("DELETE FROM tax_packs").run();
  ok(await activate('1.0.0'));
  const packs = ok(await app.call('GET', '/tax-packs'));
  assert.equal(packs.active.version, '1.0.0');
  assert.deepEqual(packs.available.map((pack) => pack.version).sort(), ['1.0.0', '1.2.0']);
  const item = await product({});
  assert.equal(JSON.parse((await order([{ product_id: item.id }])).tax_snapshot).packVersion, '1.0.0');
});
