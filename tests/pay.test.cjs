// Commission, tips and payouts: docs/design/money.md 6 and 7.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { split } = require('../dist/main/services/commission');
const { quantityAmount, refundTotal } = require('../dist/shared/refund-math');

let app;
const as = {};
const ids = {};
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const total = (rows, key = 'amount') => Math.round(rows.reduce((sum, row) => sum + row[key], 0) * 1000) / 1000 + 0;
const entries = (billId) => sql('SELECT * FROM commission_entries WHERE bill_id = ? ORDER BY id').all(billId);
const tipsOf = (billId) => sql('SELECT * FROM tip_entries WHERE bill_id = ? ORDER BY id').all(billId);
const held = (billId) => {
  const result = {};
  for (const row of tipsOf(billId)) result[row.staff_id] = Math.round(((result[row.staff_id] ?? 0) + row.amount) * 1000) / 1000;
  return result;
};

before(async () => {
  app = await startApp();
  as.owner = app.token;
  ids.owner = sql('SELECT id FROM users').get().id;
  for (const [role, pin] of [['manager', '1111'], ['cashier', '2222'], ['stylist', '3333']]) {
    const email = `${role}@example.com`;
    ids[role] = ok(await app.call('POST', '/staff', { name: role, email, password: 'some-pass', role, pin })).staff.id;
    as[role] = ok(await app.call('POST', '/auth/login', { email, password: 'some-pass' }, '')).access_token;
  }
  // Someone without a sign-in.
  ids.helper = ok(await app.call('POST', '/staff', { name: 'helper' })).staff.id;
});
after(() => app.close());

const product = async (fields) => ok(await app.call('POST', '/products', { name: 'Item', price: 100, ...fields })).product;
const rule = (fields) => app.call('PUT', '/pay/rules', { rule: { target: 'services', kind: 'percent', ...fields } });
const clearRules = () => sql('DELETE FROM commission_rules').run();

/** A ticket for `lines` of [product, person, quantity] with its bill. */
async function ticket(lines) {
  const { order } = ok(await app.call('POST', '/orders', {
    items: lines.map(([item, who, quantity = 1]) => ({ product_id: item.id, quantity, performed_by_user_id: who ? ids[who] : undefined })),
  }));
  const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
  const items = sql('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(order.id);
  return { order, bill, items };
}
const shareOut = (item, shares) => app.call('PUT', `/pay/items/${item.id}/staff`, { staff: shares.map(([who, share]) => ({ staff_id: ids[who], share })) });
const pay = async (bill, extra = {}) => ok(await app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash', ...extra })).bill;
const refund = async (bill, item, quantity, extra = {}) => {
  const left = ok(await app.call('GET', `/refunds/refundable/${bill.id}`));
  const line = left.lines.find((row) => row.order_item_id === item.id);
  const digits = { KWD: 3, JPY: 0 }[sql("SELECT value FROM settings WHERE key = 'currency'").get().value] ?? 2;
  const units = (value) => Math.round(value * 10 ** digits);
  const part = quantityAmount({ net: units(line.net), left: units(line.left), quantity: line.quantity, leftQuantity: line.left_quantity }, quantity);
  const empties = part === units(line.left) && left.lines.every((row) => row === line || row.left === 0);
  const amount = part / 10 ** digits;
  const sum = refundTotal({ sum: part, billLeft: units(left.left), empties, step: left.whole_units ? 10 ** digits : 1 }) / 10 ** digits;
  return ok(await app.call('POST', '/refunds', {
    bill_id: bill.id, client_request_id: crypto.randomUUID(), reason: 'not_satisfied',
    lines: [{ order_item_id: item.id, quantity, amount }], back: [{ method: 'cash', amount: sum }], ...extra,
  })).refund;
};
const payout = (fields, who = 'owner') => app.call('POST', '/pay/payouts', { method: 'card', client_request_id: crypto.randomUUID(), ...fields }, as[who]);

test('parts of a split always add up', () => {
  for (const whole of [100, 101, 1, 0, -101, 99999]) {
    for (const weights of [[50, 50], [70, 30], [1, 1, 1], [33.33, 66.67]]) {
      assert.equal(split(whole, weights).reduce((sum, part) => sum + part, 0), whole);
    }
  }
});

test('one rule applies: own before everyone\'s, item before category before all', async () => {
  const category = { id: 'cat-hair' };
  sql("INSERT INTO categories (id, name, created_at, updated_at) VALUES ('cat-hair', 'Hair', datetime('now'), datetime('now'))").run();
  const service = await product({ price: 1000, category_id: category.id });
  const retail = await product({ price: 200, kind: 'retail' });
  const rules = [
    [{ value: 1 }, 10],
    [{ target: 'category', target_id: category.id, value: 2 }, 20],
    [{ target: 'item', target_id: service.id, value: 3 }, 30],
    [{ staff_id: ids.stylist, value: 4 }, 40],
    [{ staff_id: ids.stylist, target: 'category', target_id: category.id, value: 5 }, 50],
    [{ staff_id: ids.stylist, target: 'item', target_id: service.id, value: 6 }, 60],
  ];
  clearRules();
  const none = await ticket([[service, 'stylist'], [retail, 'stylist']]);
  await pay(none.bill);
  assert.deepEqual(entries(none.bill.id).map((row) => [row.amount, row.rule_kind, row.base]), [[0, null, 1000], [0, null, 200]]);

  for (const [fields, expected] of rules) {
    ok(await rule(fields));
    const sale = await ticket([[service, 'stylist']]);
    await pay(sale.bill);
    assert.equal(entries(sale.bill.id)[0].amount, expected, JSON.stringify(fields));
  }
  // A product rule does not touch services, and the other way round.
  ok(await rule({ target: 'products', kind: 'fixed', value: 15 }));
  const sale = await ticket([[retail, 'stylist', 2], [service, null]]);
  await pay(sale.bill);
  assert.deepEqual(entries(sale.bill.id).map((row) => row.amount), [30]);
  assert.ok(ok(await app.call('GET', '/pay')).nobody.count >= 1);

  // Saving the same person and target again replaces the rule; a later change leaves past entries.
  ok(await rule({ target: 'products', kind: 'fixed', value: 20 }));
  assert.equal(sql("SELECT COUNT(*) AS n FROM commission_rules WHERE target = 'products'").get().n, 1);
  assert.equal(entries(sale.bill.id)[0].amount, 30);
  assert.equal((await rule({ value: 101 })).status, 400);
  assert.equal((await app.call('PUT', '/pay/rules', { base: 'before_discount' }, as.manager)).status, 403);
  assert.equal((await app.call('PUT', '/settings/commission_base', { value: 'before_discount' }, as.manager)).status, 400);
});

test('two people share a line, each by their own rule, set before payment only', async () => {
  clearRules();
  ok(await rule({ staff_id: ids.stylist, value: 20 }));
  ok(await rule({ staff_id: ids.helper, kind: 'fixed', value: 50 }));
  const service = await product({ price: 100.01 });
  const sale = await ticket([[service, 'stylist']]);
  const [item] = sale.items;
  assert.equal((await shareOut(item, [['stylist', 70], ['helper', 40]])).status, 400);
  assert.equal((await shareOut(item, [['stylist', 50], ['stylist', 50]])).status, 400);
  assert.equal((await app.call('PUT', `/pay/items/${item.id}/staff`, { staff: [] }, as.stylist)).status, 403);
  ok(await shareOut(item, [['stylist', 70], ['helper', 30]]));
  await pay(sale.bill);
  const rows = entries(sale.bill.id);
  assert.deepEqual(rows.map((row) => [row.staff_id, row.share, row.amount]), [[ids.stylist, 70, 14], [ids.helper, 30, 15]]);
  // The bill is rounded to a whole rupee; the shares add up to the line.
  assert.equal(total(rows, 'base'), 100.01);
  assert.equal((await shareOut(item, [['helper', 100]])).status, 409);

  // Changing the main person elsewhere drops the split.
  const other = await ticket([[service, 'stylist']]);
  ok(await shareOut(other.items[0], [['stylist', 50], ['helper', 50]]));
  sql('UPDATE order_items SET performed_by_user_id = ? WHERE id = ?').run(ids.manager, other.items[0].id);
  await pay(other.bill);
  assert.deepEqual(entries(other.bill.id).map((row) => [row.staff_id, row.share]), [[ids.manager, 100]]);

  // The first named becomes the main person of the item.
  const moved = await ticket([[service, 'stylist']]);
  const { items } = ok(await shareOut(moved.items[0], [['helper', 100]]));
  assert.deepEqual(items[0].shares, [{ staff_id: ids.helper, share: 100 }]);
  assert.equal(sql('SELECT performed_by_user_id AS id FROM order_items WHERE id = ?').get(moved.items[0].id).id, ids.helper);
});

test('commission on the price after discount, or on the list price without tax', async () => {
  clearRules();
  ok(await rule({ value: 10 }));
  app.db.upsertSettings({ tax_registered: 'true', state_code: '29' });
  try {
    const service = await product({ price: 1180, tax_type: 'inclusive', tax_rate: 18 });
    for (const [base, expected] of [['after_discount', 900], ['before_discount', 1000]]) {
      ok(await app.call('PUT', '/pay/rules', { base }));
      const sale = await ticket([[service, 'stylist']]);
      const { bill } = ok(await app.call('POST', `/bills/${sale.bill.id}/applyDiscount`, { type: 'percentage', value: 10, reason: 'test' }));
      await pay(bill);
      assert.deepEqual(entries(bill.id).map((row) => [row.base, row.amount]), [[expected, expected / 10]]);
    }
  } finally {
    app.db.upsertSettings({ tax_registered: 'false', commission_base: 'after_discount' });
  }
});

for (const [currency, price] of [['INR', 33.35], ['KWD', 3.335], ['JPY', 335]]) {
  test(`part refunds take back exactly what was written, in ${currency}`, async () => {
    clearRules();
    ok(await rule({ value: 33 }));
    app.db.upsertSettings({ currency });
    try {
      const service = await product({ price });
      const sale = await ticket([[service, 'stylist', 3]]);
      ok(await shareOut(sale.items[0], [['stylist', 50], ['helper', 50]]));
      const bill = await pay(sale.bill);
      const written = entries(bill.id);
      // The bill may be rounded to a whole rupee; the lines are not.
      assert.equal(total(written, 'base'), Number((price * 3).toFixed(3)));
      for (const quantity of [1, 1, 1]) await refund(bill, sale.items[0], quantity);
      for (const person of [ids.stylist, ids.helper]) {
        const own = entries(bill.id).filter((row) => row.staff_id === person);
        assert.equal(total(own), 0);
        assert.equal(total(own, 'base'), 0);
      }
    } finally {
      app.db.upsertSettings({ currency: 'INR' });
    }
  });
}

test('paid out entries stay as they are; a later refund comes off the next payout', async () => {
  clearRules();
  ok(await rule({ value: 10 }));
  sql('UPDATE commission_entries SET payout_id = -1 WHERE payout_id IS NULL').run();
  const service = await product({ price: 500 });
  const sale = await ticket([[service, 'stylist', 2]]);
  const bill = await pay(sale.bill);

  assert.equal((await payout({ staff_id: ids.stylist }, 'manager')).status, 403, 'commission is the owner\'s to pay');
  const id = 'pay-once';
  const first = ok(await payout({ staff_id: ids.stylist, client_request_id: id })).payout;
  assert.deepEqual([first.commission, first.total], [100, 100]);
  assert.equal(ok(await payout({ staff_id: ids.stylist, client_request_id: id })).payout.id, first.id);
  assert.equal((await payout({ staff_id: ids.stylist })).status, 409, 'nothing left');

  const locked = entries(bill.id);
  await refund(bill, sale.items[0], 1);
  assert.deepEqual(entries(bill.id).slice(0, locked.length), locked);
  const details = ok(await app.call('GET', `/pay/${ids.stylist}`));
  assert.equal(details.due.total, -50);
  assert.equal((await payout({ staff_id: ids.stylist })).status, 409, 'a negative sum is carried forward');
  ok(await app.call('POST', '/pay/adjustments', { staff_id: ids.stylist, amount: 80, reason: 'bonus' }));
  assert.equal(ok(await payout({ staff_id: ids.stylist })).payout.total, 30);

  assert.equal((await app.call('POST', `/pay/payouts/${first.id}/cancel`, { reason: 'wrong' }, as.manager)).status, 403);
  ok(await app.call('POST', `/pay/payouts/${first.id}/cancel`, { reason: 'wrong' }));
  assert.equal(ok(await app.call('GET', `/pay/${ids.stylist}`)).due.total, 100);
});

test('staff see only their own pay, and someone without a sign-in has pay too', async () => {
  const mine = ok(await app.call('GET', '/pay/mine', undefined, as.stylist));
  assert.equal(mine.name, 'stylist');
  assert.equal((await app.call('GET', `/pay/${ids.helper}`, undefined, as.stylist)).status, 403);
  assert.equal((await app.call('GET', '/pay', undefined, as.stylist)).status, 403);
  assert.ok(ok(await app.call('GET', '/pay')).rows.some((row) => row.staff_id === ids.helper));
  assert.equal((await app.call('DELETE', `/staff/${ids.helper}`)).status, 409);
});

test('a tip is split by line value, can be changed, and is reversed by corrections and refunds', async () => {
  const cut = await product({ price: 300 });
  const colour = await product({ price: 100 });
  const sale = await ticket([[cut, 'stylist'], [colour, 'helper']]);
  const bill = await pay(sale.bill, { method: 'card', tip: 40 });
  assert.deepEqual(held(bill.id), { [ids.stylist]: 30, [ids.helper]: 10 });

  ok(await app.call('POST', `/bills/${bill.id}/tip`, { method: 'cash', tip: 10, tip_shares: [{ staff_id: ids.helper, share: 1 }] }));
  assert.deepEqual(held(bill.id), { [ids.stylist]: 30, [ids.helper]: 20 });

  const payment = sql("SELECT * FROM payments WHERE bill_id = ? AND method = 'card'").get(bill.id);
  ok(await app.call('POST', `/bills/${bill.id}/payments/${payment.id}/correct`, { method: 'cash', reason: 'wrong' }));
  assert.deepEqual(held(bill.id), { [ids.stylist]: 30, [ids.helper]: 20 });
  assert.equal(total(tipsOf(bill.id).filter((row) => row.method === 'card')), 0);

  const split50 = { shares: [{ staff_id: ids.stylist, share: 25 }, { staff_id: ids.helper, share: 25 }] };
  assert.equal((await app.call('PUT', `/pay/bills/${bill.id}/tips`, split50, as.stylist)).status, 403);
  assert.equal(ok(await app.call('PUT', `/pay/bills/${bill.id}/tips`, split50)).total, 50);
  assert.deepEqual(held(bill.id), { [ids.stylist]: 25, [ids.helper]: 25 });

  await refund(bill, sale.items[0], 1, { return_tip: true });
  assert.deepEqual(held(bill.id), { [ids.stylist]: 0, [ids.helper]: 0 });
});

test('tips paid from the drawer, and a payout cancelled after that day closed', async () => {
  sql('UPDATE tip_entries SET payout_id = -1 WHERE payout_id IS NULL').run();
  const service = await product({ price: 100 });
  const sale = await ticket([[service, 'helper']]);
  const bill = await pay(sale.bill, { method: 'card', tip: 25 });
  const body = { staff_id: ids.helper, tips_only: true, method: 'cash', from_drawer: true };
  assert.equal((await payout(body, 'cashier')).status, 409, 'the day is not open');
  assert.equal((await payout(body, 'stylist')).status, 403);
  ok(await app.call('POST', '/cash/open', { opening_float: 100 }));
  assert.deepEqual(ok(await app.call('GET', '/pay/tips', undefined, as.cashier)).rows, [{ staff_id: ids.helper, name: 'helper', amount: 25 }]);

  const cash = async () => ok(await app.call('GET', '/cash/current')).day;
  const inDrawer = async () => (await cash()).report.methods.find((row) => row.method === 'cash').expected;
  // The drawer already holds the cash of the sales made earlier today.
  const first = ok(await payout(body, 'cashier')).payout;
  assert.deepEqual([first.tips, first.commission, first.total], [25, 0, 25]);
  const paidOut = await inDrawer();
  assert.equal((await app.call('PUT', `/pay/bills/${bill.id}/tips`, { shares: [{ staff_id: ids.stylist, share: 1 }] })).status, 409);

  // Cancelled the same day: the entry is voided.
  ok(await app.call('POST', `/pay/payouts/${first.id}/cancel`, { reason: 'mistake' }));
  assert.equal(await inDrawer(), paidOut + 25);

  const second = ok(await payout(body, 'cashier')).payout;
  const day = await cash();
  ok(await app.call('POST', `/cash/${day.id}/close`, { version: day.version, counted: { cash: paidOut }, left_in_drawer: paidOut }));
  ok(await app.call('POST', '/cash/open', { opening_float: paidOut }));
  ok(await app.call('POST', `/pay/payouts/${second.id}/cancel`, { reason: 'mistake' }));
  assert.equal(await inDrawer(), paidOut + 25);
  const back = sql('SELECT * FROM cash_movements WHERE payout_id = ? ORDER BY id').all(second.id);
  assert.deepEqual(back.map((row) => [row.kind, row.voided_at]), [['payout', null], ['in', null]]);
  assert.equal((await app.call('POST', `/cash/movements/${back[1].id}/void`, { reason: 'x' })).status, 409);
});

test('a new category has an id, so that a commission rule can name it', async () => {
  const made = await app.call('POST', '/categories', { name: 'Brows' });
  assert.equal(made.status, 201);
  assert.ok(made.body.category.id);
  const rule = { target: 'category', target_id: made.body.category.id, kind: 'percent', value: 10 };
  assert.equal((await app.call('PUT', '/pay/rules', { rule })).status, 200);
});

test('the day report names someone without a sign-in by their tip', async () => {
  if (!ok(await app.call('GET', '/cash/current')).day) ok(await app.call('POST', '/cash/open', { opening_float: 0 }));
  const { bill } = await ticket([[await product({ kind: 'service' }), 'helper']]);
  await pay(bill, { amount: 130, tip: 30 });
  const { tips } = ok(await app.call('GET', '/cash/current')).day.report;
  assert.ok(tips.some((row) => row.name === 'helper' && row.amount >= 30), JSON.stringify(tips));
});
