// Gift vouchers: paying, correcting, refunding and replacing them. docs/design/repeat-visits.md 5.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { salon } = require('./helpers/prepaid.cjs');

const inSalon = (options, work) => async () => {
  const s = await salon(options);
  try { await work(s, await s.service()); } finally { await s.close(); }
};

const billFor = async (s, product, customer) => s.bill(await s.order([{ product_id: product.id, quantity: 1 }], customer));
const byVoucher = (s, bill, code, values = {}, as) => s.pay(bill, { method: 'prepaid_voucher', code, ...values }, as);
const balanceOf = async (s, held) => (await s.holding(held.id)).balance.amount;
const version = async (s, held) => (await s.holding(held.id)).version;
const rows = (s, billId) => s.sql('SELECT * FROM payments WHERE bill_id = ? ORDER BY id').all(billId);
const correct = (s, bill, row, values) => s.app.call('POST', `/bills/${bill.id}/payments/${row.id}/correct`, { reason: 'mistake', ...values });
const refund = (s, bill, amount, back) => s.app.call('POST', '/refunds', {
  bill_id: bill.id, client_request_id: s.requestId(), reason: 'not_satisfied',
  lines: [{ order_item_id: s.items(bill.order_id)[0].id, quantity: 0, amount }], back,
});

for (const [currency, value, price] of [['INR', 1500, 1000], ['KWD', 15, 10], ['JPY', 1500, 1000]]) {
  test(`a voucher pays part and whole bills until it is empty, and a refund goes back on it, in ${currency}`, inSalon({ currency }, async (s) => {
    const cut = await s.service({ price });
    const held = await s.sellVoucher(value);
    assert.match(held.code, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    assert.equal(s.units(held.bill.tax_amount), 0, 'an advance is not taxed');
    assert.equal(held.balance.amount, value);

    const first = await billFor(s, cut);
    const paid = s.ok(await byVoucher(s, first, held.code));
    assert.equal(paid.bill.payment_status, 'paid');
    assert.equal(s.units(paid.voucher_left), s.units(value - price));
    assert.ok(paid.bill.tax_amount > 0);

    const second = await billFor(s, cut);
    const part = s.ok(await byVoucher(s, second, held.code.toLowerCase().replaceAll('-', ' ')));
    assert.equal(part.bill.payment_status, 'partial');
    assert.equal(part.voucher_left, 0);
    assert.equal((await byVoucher(s, second, held.code)).body.code, 'not_enough');
    s.ok(await s.pay(second));

    s.ok(await refund(s, s.billRow(first.id), s.billRow(first.id).total, [{ method: 'prepaid_voucher', amount: s.billRow(first.id).total }]));
    assert.equal(s.units(await balanceOf(s, held)), s.units(price));
    const over = await refund(s, s.billRow(second.id), s.billRow(second.id).total, [{ method: 'prepaid_voucher', amount: s.billRow(second.id).total }]);
    assert.equal(over.status, 409, 'no more back to the voucher than it paid');
    s.sound();
  }));
}

test('the last of a voucher goes to one desk, and a payment sent again takes it once', inSalon({}, async (s, cut) => {
  const held = await s.sellVoucher(1000);
  const bills = [await billFor(s, cut), await billFor(s, cut)];
  const both = await Promise.all(bills.map((bill) => byVoucher(s, bill, held.code, { amount: 1000 })));
  assert.deepEqual(both.map((res) => res.status).sort(), [200, 409]);
  assert.equal(await balanceOf(s, held), 0);

  const again = await s.sellVoucher(3000);
  const bill = await billFor(s, cut);
  const request = { amount: 400, client_request_id: s.requestId() };
  s.ok(await byVoucher(s, bill, again.code, request));
  s.ok(await byVoucher(s, bill, again.code, request));
  assert.equal(await balanceOf(s, again), 2600);
  assert.equal(s.billRow(bill.id).paid_amount, 400);
  assert.equal((await byVoucher(s, bill, again.code, { amount: 900 })).status, 400, 'more than is due');
  assert.equal((await s.pay(bill, { method: 'prepaid_voucher', code: again.code, tip: 10 })).status, 400);
  s.sound();
}));

test('correcting or removing a payment moves the voucher with it', inSalon({}, async (s, cut) => {
  const held = await s.sellVoucher(3000);
  const bill = await billFor(s, cut);
  s.ok(await byVoucher(s, bill, held.code, { amount: 400 }));
  s.ok(await correct(s, bill, rows(s, bill.id)[0], { remove: true }));
  assert.equal(await balanceOf(s, held), 3000);
  assert.equal(s.billRow(bill.id).paid_amount, 0);

  s.ok(await s.pay(bill));
  const cash = rows(s, bill.id).at(-1);
  assert.equal((await correct(s, bill, cash, { method: 'prepaid_voucher' })).status, 404, 'needs the code');
  s.ok(await correct(s, bill, cash, { method: 'prepaid_voucher', code: held.code }));
  assert.equal(await balanceOf(s, held), 2000);
  s.ok(await correct(s, bill, rows(s, bill.id).at(-1), { method: 'card' }));
  assert.equal(await balanceOf(s, held), 3000);
  assert.equal(s.billRow(bill.id).payment_status, 'paid');
  s.sound();
}));

test('a sale that was activated stays right when its payment is corrected', inSalon({}, async (s) => {
  const held = await s.sellVoucher(700);
  const row = rows(s, held.bill.id)[0];
  s.ok(await correct(s, held.bill, row, { method: 'card' }));
  assert.equal((await correct(s, held.bill, rows(s, held.bill.id).at(-1), { remove: true })).status, 409);
  assert.equal(await balanceOf(s, held), 700);
  const other = await s.sellVoucher(500);
  assert.equal((await correct(s, held.bill, rows(s, held.bill.id).at(-1), { method: 'prepaid_voucher', code: other.code })).status, 400);
  assert.equal(await balanceOf(s, other), 500);
  s.sound();
}));

test('points and vouchers buy nothing they should not, and no method may take the reserved names', inSalon({}, async (s, cut) => {
  const held = await s.sellVoucher(2000);
  const voucher = (await s.call('GET', '/prepaid/plans')).voucher_product_id;
  const client = await s.client();
  const order = await s.order([{ product_id: voucher, quantity: 1, sale: { value: 500 } }], client);
  const bill = await s.bill(order);
  assert.equal((await byVoucher(s, bill, held.code)).status, 400);
  assert.equal((await s.pay(bill, { method: 'wallet' })).status, 400);
  const plain = await billFor(s, cut);
  for (const method of ['prepaid_package', 'Prepaid_Voucher', ' prepaid_x']) {
    assert.equal((await s.pay(plain, { method, amount: 1000 })).status, 400, method);
  }
  s.ok(await s.pay(plain));
  assert.equal((await s.app.call('POST', `/bills/${plain.id}/tip`, { method: 'prepaid_voucher', tip: 10 })).status, 400);
  assert.equal((await s.app.call('POST', `/bills/${plain.id}/tip`, { method: 'prepaid_package', tip: 10 })).status, 400);
}));

test('the sale of a voucher is refunded from the voucher, for what is left on it', inSalon({}, async (s, cut) => {
  const held = await s.sellVoucher(1500);
  s.ok(await byVoucher(s, await billFor(s, cut), held.code));
  const direct = await refund(s, held.bill, 1500, [{ method: 'cash', amount: 1500 }]);
  assert.equal(direct.body.code, 'use_package_refund');
  const done = s.ok(await s.action(held, 'refund', {
    version: await version(s, held), fee: 0, back: [{ method: 'cash', amount: 500 }], reason: 'not_satisfied', client_request_id: s.requestId(),
  }));
  assert.equal(done.refund.total, 500);
  assert.equal(done.holding.balance.amount, 0);
  assert.equal((await byVoucher(s, await billFor(s, cut), held.code)).body.code, 'not_active');
  s.sound();
}));

test('a lost voucher gets a new code, and money refunded later goes to the new one', inSalon({}, async (s, cut) => {
  const held = await s.sellVoucher(1500);
  const bill = await billFor(s, cut);
  s.ok(await byVoucher(s, bill, held.code));
  const next = s.ok(await s.action(held, 'reissue', { version: await version(s, held), reason: 'lost' })).holding;
  assert.notEqual(next.code, held.code);
  assert.equal(next.balance.amount, 500);
  assert.equal((await byVoucher(s, await billFor(s, cut), held.code)).body.code, 'replaced');
  s.ok(await refund(s, s.billRow(bill.id), 1000, [{ method: 'prepaid_voucher', amount: 1000 }]));
  assert.equal(await balanceOf(s, next), 1500);
  assert.equal(await balanceOf(s, held), 0);
  s.sound();
}));

test('codes are shown whole only to those who may change them, are never logged, and guessing is limited', inSalon({}, async (s, cut) => {
  const held = await s.sellVoucher(800);
  const plain = held.code.replaceAll('-', '');
  const cashier = await s.signIn('cashier');
  assert.equal((await s.call('GET', `/prepaid/${held.id}`, undefined, cashier)).holding.code, `••••-••••-${plain.slice(-4)}`);
  assert.equal((await s.call('GET', `/prepaid?q=${plain}`, undefined, cashier)).holdings.length, 0);
  const version1 = await version(s, held);
  s.ok(await s.action(held, 'adjust', { version: version1, amount: -100, reason: 'test', client_request_id: s.requestId() }));
  const next = s.ok(await s.action(held, 'reissue', { version: await version(s, held), reason: 'lost' })).holding;
  const log = JSON.stringify(s.sql('SELECT * FROM audit_log').all()).toUpperCase();
  for (const code of [held.code, next.code]) {
    assert.equal(log.includes(code), false);
    assert.equal(log.includes(code.replaceAll('-', '')), false);
  }

  const bill = await billFor(s, cut);
  const tries = [];
  for (let n = 0; n < 5; n++) tries.push((await byVoucher(s, bill, 'WRONGWRONGWR', {}, cashier)).status);
  assert.deepEqual(tries, [404, 404, 404, 404, 429]);
  assert.equal((await byVoucher(s, bill, next.code, {}, cashier)).status, 429);
  assert.equal((await s.app.call('POST', '/prepaid/lookup', { code: next.code }, cashier)).status, 429);
  s.ok(await byVoucher(s, bill, next.code));
}));

test('a voucher taxed when sold comes off the lines, and leaves no payment', inSalon({}, async (s, cut) => {
  s.sql("UPDATE products SET is_active = 0 WHERE kind = 'service' AND id != ?").run(cut.id);
  await s.call('PUT', '/prepaid/settings', { tax_when_voucher: 'sale' });
  const held = await s.sellVoucher(1500);
  assert.equal(held.tax_at, 'sale');
  assert.ok(held.bill.tax_amount > 0);

  const first = await billFor(s, cut);
  const request = { client_request_id: s.requestId() };
  const paid = s.ok(await byVoucher(s, first, held.code, request));
  assert.equal(paid.bill.total, 0);
  assert.equal(paid.bill.tax_amount, 0);
  assert.equal(paid.bill.payment_status, 'paid');
  assert.equal(paid.voucher_left, 500);
  s.ok(await byVoucher(s, first, held.code, request));
  assert.equal(await balanceOf(s, held), 500);

  const second = await billFor(s, cut);
  const part = s.ok(await byVoucher(s, second, held.code));
  assert.equal(part.bill.total, 500);
  assert.equal(part.voucher_left, 0);
  // Cancelling the ticket puts it back.
  await s.call('PATCH', `/orders/${second.order_id}/status`, { status: 'cancelled', reason: 'x' });
  assert.equal(await balanceOf(s, held), 500);
  s.sound();
}));

test('a voucher taxed when sold refuses a bill with a bill discount', inSalon({}, async (s, cut) => {
  s.sql("UPDATE products SET is_active = 0 WHERE kind = 'service' AND id != ?").run(cut.id);
  await s.call('PUT', '/prepaid/settings', { tax_when_voucher: 'sale' });
  const held = await s.sellVoucher(1500);
  const bill = await billFor(s, cut);
  await s.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'fixed', value: 10, reason: 'x' });
  assert.equal((await byVoucher(s, s.billRow(bill.id), held.code)).status, 400);
  assert.equal(await balanceOf(s, held), 1500);
}));
