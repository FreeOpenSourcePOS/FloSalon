// Refunds and credit notes: docs/design/money.md 4.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const hooks = require('../dist/main/services/bill-hooks');
const { quantityAmount, refundTotal } = require('../dist/shared/refund-math');
const { renderCreditNote } = require('../dist/main/printers/credit-note');

let app, asManager, asCashier, asStylist, managerId;
const hooked = [];
before(async () => {
  const onRefund = hooks.onRefund;
  hooks.onRefund = (id) => { hooked.push(id); onRefund(id); };
  app = await startApp();
  const signIn = async (role, pin) => {
    ok(await app.call('POST', '/staff', { name: role, email: `${role}@example.com`, password: 'some-pass', role, pin }));
    return ok(await app.call('POST', '/auth/login', { email: `${role}@example.com`, password: 'some-pass' }, '')).access_token;
  };
  asManager = await signIn('manager', '1111');
  asCashier = await signIn('cashier');
  asStylist = await signIn('stylist');
  managerId = sql("SELECT id FROM users WHERE role = 'manager'").get().id;
});
after(() => app.close());

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const billRow = (id) => sql('SELECT * FROM bills WHERE id = ?').get(id);
const moneyRows = (billId) => sql("SELECT * FROM payments WHERE bill_id = ? AND kind != 'refund' ORDER BY id").all(billId);
const stockOf = (id) => sql('SELECT stock_quantity FROM products WHERE id = ?').get(id).stock_quantity;
const product = async (values) => ok(await app.call('POST', '/products', { name: 'Item', price: 100, ...values })).product;

/** A bill for `lines` of [product, quantity], paid with `payments` of [method, amount] or in cash. */
async function sale(lines, { discount, payments } = {}) {
  const { order } = ok(await app.call('POST', '/orders', { items: lines.map(([item, quantity = 1]) => ({ product_id: item.id, quantity })) }));
  let { bill } = ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
  if (discount) bill = ok(await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'fixed', value: discount, reason: 'test' })).bill;
  for (const [method, amount] of payments ?? [['cash']]) {
    ok(await app.call('POST', `/bills/${bill.id}/payment`, { method, amount }));
  }
  return billRow(bill.id);
}

const refundable = async (bill) => ok(await app.call('GET', `/refunds/refundable/${bill.id}`));

/** Asks for `wanted` [index, quantity or amount object] the way the screen does, paying back as the bill was paid. */
async function ask(bill, wanted, extra = {}, as) {
  const left = await refundable(bill);
  const digits = { KWD: 3, JPY: 0 }[sql("SELECT value FROM settings WHERE key = 'currency'").get().value] ?? 2;
  const units = (value) => Math.round(value * 10 ** digits);
  const lines = wanted.map(([index, { quantity = 0, amount, restock }]) => {
    const line = left.lines[index];
    const whole = quantityAmount({ net: units(line.net), left: units(line.left), quantity: line.quantity, leftQuantity: line.left_quantity }, quantity);
    return { order_item_id: line.order_item_id, quantity, amount: amount ?? whole / 10 ** digits, restock };
  });
  const chosen = lines.reduce((sum, line) => sum + units(line.amount), 0);
  const empties = left.lines.every((line) => units(line.left) === units(lines.find((entry) => entry.order_item_id === line.order_item_id)?.amount ?? 0));
  let rest = refundTotal({ sum: chosen, billLeft: units(left.left), empties, step: left.whole_units ? 10 ** digits : 1 });
  const back = left.methods.flatMap((row) => {
    const share = Math.min(rest, units(row.left));
    rest -= share;
    return share > 0 ? [{ method: row.method, amount: share / 10 ** digits }] : [];
  });
  const body = { bill_id: bill.id, client_request_id: crypto.randomUUID(), reason: 'not_satisfied', lines, back, ...extra };
  return app.call('POST', '/refunds', body, as);
}
const refund = async (...args) => ok(await ask(...args)).refund;

for (const [currency, digits, price, discount] of [['INR', 2, 33.35, 1], ['KWD', 3, 3.335, 0.1], ['JPY', 0, 335, 10]]) {
  test(`part refunds add up to the bill in ${currency}, never more`, async () => {
    app.db.upsertSettings({ currency, tax_registered: 'true', state_code: '29' });
    try {
      const units = (value) => Math.round(value * 10 ** digits);
      const service = await product({ price, tax_type: 'exclusive', tax_rate: 18 });
      const other = await product({ price: price * 2, tax_type: 'inclusive', tax_rate: 5 });
      const bill = await sale([[service, 3], [other, 1]], { discount });
      const first = (await refundable(bill)).lines[1];
      const parts = [
        await refund(bill, [[0, { quantity: 1 }], [1, { amount: Number((first.net / 3).toFixed(digits)) }]]),
        await refund(bill, [[0, { quantity: 1 }]]),
        await refund(bill, [[0, { quantity: 1 }], [1, { quantity: 1 }]]),
      ];
      const sum = (key) => parts.reduce((all, part) => all + units(part[key]), 0);
      assert.equal(sum('total'), units(bill.total));
      assert.equal(sum('tax_amount'), units(bill.tax_amount));
      for (const part of parts) {
        assert.equal(units(part.subtotal) + units(part.tax_amount) + units(part.round_off), units(part.total));
        assert.equal(part.payments.reduce((all, row) => all - units(row.amount), 0), units(part.total));
      }
      assert.equal((await refundable(bill)).left, 0);
      const again = await app.call('POST', '/refunds', { bill_id: bill.id, client_request_id: 'more', reason: 'not_satisfied', lines: [{ order_item_id: first.order_item_id, amount: 1 }], back: [] });
      assert.equal(again.status, 409);
    } finally {
      app.db.upsertSettings({ currency: 'INR', tax_registered: 'false' });
    }
  });
}

test('tax is taken from the bill as it was, not from today\'s rate', async () => {
  app.db.upsertSettings({ tax_registered: 'true', state_code: '29' });
  try {
    const service = await product({ price: 1000, tax_type: 'exclusive', tax_rate: 18 });
    const bill = await sale([[service, 2]]);
    ok(await app.call('PUT', `/products/${service.id}`, { tax_rate: 5 }));
    const note = await refund(bill, [[0, { quantity: 1 }]]);
    assert.deepEqual([note.total, note.subtotal, note.tax_amount], [1180, 1000, 180]);
    assert.equal(JSON.parse(note.tax_breakdown).reduce((all, part) => all + part.amount, 0), 180);
    assert.equal(note.document.title, 'credit_note');
  } finally {
    app.db.upsertSettings({ tax_registered: 'false' });
  }
});

test('the bill and its payments stay; a repeated request makes one refund', async () => {
  const bill = await sale([[await product({}), 2]]);
  const [billBefore, rowsBefore, hooksBefore] = [billRow(bill.id), moneyRows(bill.id), hooked.length];
  const body = { client_request_id: 'once-1' };
  const first = await refund(bill, [[0, { quantity: 1 }]], body);
  const line = first.lines[0].order_item_id;
  const again = ok(await app.call('POST', '/refunds', { bill_id: bill.id, ...body, reason: 'not_satisfied', lines: [{ order_item_id: line, quantity: 1 }], back: [] })).refund;
  assert.equal(again.id, first.id);
  assert.equal(sql('SELECT COUNT(*) AS n FROM refunds WHERE bill_id = ?').get(bill.id).n, 1);
  assert.deepEqual(hooked.slice(hooksBefore), [first.id]);
  assert.deepEqual(billRow(bill.id), billBefore);
  assert.deepEqual(moneyRows(bill.id), rowsBefore);
  assert.equal(sql("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'refund.created' AND entity_id = ?").get(String(first.id)).n, 1);
  assert.equal(ok(await app.call('GET', `/refunds?bill_id=${bill.id}`)).refunds.length, 1);
});

test('only a paid bill, with a reason, within what is left', async () => {
  const item = await product({});
  const part = await sale([[item]], { payments: [['card', 40]] });
  assert.equal((await app.call('GET', `/refunds/refundable/${part.id}`)).status, 409);
  const bill = await sale([[item]]);
  assert.equal((await ask(bill, [[0, { quantity: 1 }]], { reason: '' })).status, 400);
  assert.equal((await ask(bill, [[0, { quantity: 1 }]], { reason: 'other' })).status, 400);
  assert.equal((await ask(bill, [[0, { quantity: 1, amount: 101 }]])).status, 409);
  assert.equal((await ask(bill, [[0, { quantity: 1 }]], { back: [{ method: 'cash', amount: 99 }] })).status, 400);
  assert.equal((await ask(bill, [[0, { quantity: 1, restock: true }]])).status, 400, 'services have no stock');
});

test('money goes back as it was paid; another method takes the owner', async () => {
  const bill = await sale([[await product({})]], { payments: [['card', 60], ['cash']] });
  assert.deepEqual((await refundable(bill)).methods, [{ method: 'card', left: 60 }, { method: 'cash', left: 40 }]);
  const over = { back: [{ method: 'card', amount: 70 }] };
  const refused = await ask(bill, [[0, { amount: 70 }]], over, asManager);
  assert.equal(refused.body.code, 'approval_needed');
  assert.deepEqual(refused.body.approvers.map((person) => person.name), ['Asha']);
  await refund(bill, [[0, { amount: 70 }]], over);
  assert.deepEqual((await refundable(bill)).methods, [{ method: 'card', left: 0 }, { method: 'cash', left: 30 }]);

  // Points go back as points only, and never more than were spent.
  const points = await sale([[await product({})]], { payments: [['card', 60], ['cash']] });
  sql("UPDATE payments SET method = 'wallet' WHERE bill_id = ? AND method = 'card'").run(points.id);
  assert.equal((await ask(points, [[0, { amount: 70 }]], { back: [{ method: 'wallet', amount: 70 }] })).status, 409);
  assert.equal((await ask(points, [[0, { amount: 50 }]], { back: [{ method: 'cash', amount: 50 }] })).status, 409);
});

test('the front desk needs a manager\'s PIN; service staff cannot refund', async () => {
  const bill = await sale([[await product({})]]);
  const line = [[0, { quantity: 1 }]];
  assert.equal((await ask(bill, line, {}, asCashier)).body.code, 'approval_needed');
  assert.equal((await ask(bill, line, { approval: { approver_id: managerId, pin: '0000' } }, asCashier)).body.code, 'wrong_pin');
  assert.equal(sql('SELECT COUNT(*) AS n FROM refunds WHERE bill_id = ?').get(bill.id).n, 0);
  const { refund: note } = ok(await ask(bill, line, { approval: { approver_id: managerId, pin: '1111' } }, asCashier));
  assert.equal(note.approved_by, managerId);
  assert.equal((await app.call('POST', '/refunds', {}, asStylist)).status, 403);
  assert.equal((await app.call('GET', `/refunds/refundable/${bill.id}`, undefined, asStylist)).status, 403);
});

test('a product goes back to stock only when asked', async () => {
  const shampoo = await product({ name: 'Shampoo', kind: 'retail' });
  sql('UPDATE products SET track_inventory = 1, stock_quantity = 10 WHERE id = ?').run(shampoo.id);
  const bill = await sale([[shampoo, 3]]);
  assert.equal(stockOf(shampoo.id), 7);
  await refund(bill, [[0, { quantity: 1 }]]);
  assert.equal(stockOf(shampoo.id), 7);
  const note = await refund(bill, [[0, { quantity: 2, restock: true }]]);
  assert.equal(stockOf(shampoo.id), 9);
  assert.equal(note.lines[0].restocked, 1);

  const gone = await sale([[shampoo]]);
  sql("UPDATE products SET deleted_at = '2027-01-01' WHERE id = ?").run(shampoo.id);
  const skipped = ok(await ask(gone, [[0, { quantity: 1, restock: true }]]));
  assert.deepEqual([skipped.stock_skipped, stockOf(shampoo.id)], [['Shampoo'], 8]);
});

test('credit notes have a number series of their own', async () => {
  const bill = await sale([[await product({}), 2]]);
  const [first, second] = [await refund(bill, [[0, { quantity: 1 }]]), await refund(bill, [[0, { quantity: 1 }]])];
  assert.match(first.number, /^CN-\d{6}-\d{4}$/);
  assert.equal(first.number.length <= 16, true);
  assert.equal(Number(second.number.slice(-4)), Number(first.number.slice(-4)) + 1);
});

test('a tip goes back only when the owner says so and it was not paid out', async () => {
  const bill = await sale([[await product({})]]);
  ok(await app.call('POST', `/bills/${bill.id}/tip`, { method: 'cash', tip: 10 }));
  const line = [[0, { quantity: 1 }]];
  assert.equal((await ask(bill, line, { return_tip: true }, asManager)).body.code, 'approval_needed');
  const note = await refund(bill, line, { return_tip: true });
  assert.deepEqual(note.payments.map((row) => [row.amount, row.tip]), [[-100, -10]]);
  assert.equal(note.total, 100);
});

test('India: after 30 November following the year of sale the tax is no longer reduced', async () => {
  app.db.upsertSettings({ tax_registered: 'true', state_code: '29' });
  try {
    const service = await product({ tax_type: 'exclusive', tax_rate: 18 });
    const fresh = await sale([[service]]);
    assert.equal((await refundable(fresh)).tax_adjustable, true);
    const old = await sale([[service]]);
    sql("UPDATE bills SET created_at = '2024-06-01 10:00:00' WHERE id = ?").run(old.id);
    assert.equal((await refundable(old)).tax_adjustable, false);
    assert.equal((await refund(old, [[0, { quantity: 1 }]])).tax_adjustable, 0);
  } finally {
    app.db.upsertSettings({ tax_registered: 'false' });
  }
});

test('the note is printed from what the refund recorded', async () => {
  const bill = await sale([[await product({ name: 'Haircut' })]]);
  const note = await refund(bill, [[0, { quantity: 1 }]], { reason: 'other', note: 'Booked twice' });
  assert.equal(note.document.title, 'refund_receipt');
  const settings = app.db.getAllSettings();
  const text = renderCreditNote({ refund: note, settings, latin: false }).lines.map((line) => `${line.text} ${line.right ?? ''}`).join('\n');
  for (const part of ['Refund receipt', note.number, bill.bill_number, 'Haircut', 'Booked twice', 'Money back']) assert.ok(text.includes(part), part);
  assert.equal((await app.call('POST', `/refunds/${note.id}/print`)).status, 400, 'no printer set up');
  assert.equal((await app.call('GET', '/refunds/999999')).status, 404);
});
