// Payments as rows: docs/design/money.md 1.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const hooks = require('../dist/main/services/bill-hooks');

let app, asCashier, asStylist;
const paidBills = [];
before(async () => {
  const onBillPaid = hooks.onBillPaid;
  hooks.onBillPaid = (billId) => { paidBills.push(billId); onBillPaid(billId); };
  app = await startApp();
  const signIn = async (role) => {
    ok(await app.call('POST', '/staff', { name: role, email: `${role}@example.com`, password: 'some-pass', role }));
    return ok(await app.call('POST', '/auth/login', { email: `${role}@example.com`, password: 'some-pass' }, '')).access_token;
  };
  asCashier = await signIn('cashier');
  asStylist = await signIn('stylist');
});
after(() => app.close());

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const rows = (billId) => sql('SELECT * FROM payments WHERE bill_id = ? ORDER BY id').all(billId);
const billRow = (billId) => sql('SELECT * FROM bills WHERE id = ?').get(billId);
const orderRow = (id) => sql('SELECT * FROM orders WHERE id = ?').get(id);
const details = (billId) => JSON.parse(billRow(billId).payment_details || '[]');
const newBill = async (price) => {
  const { product } = ok(await app.call('POST', '/products', { name: 'Item', price }));
  const { order } = ok(await app.call('POST', '/orders', { items: [{ product_id: product.id }] }));
  return ok(await app.call('POST', '/bills/generate', { order_id: order.id })).bill;
};
const pay = (bill, body, as) => app.call('POST', `/bills/${bill.id}/payment`, body, as);
const tip = (bill, body, as) => app.call('POST', `/bills/${bill.id}/tip`, body, as);
const correct = (bill, row, body, as) => app.call('POST', `/bills/${bill.id}/payments/${row.id}/correct`, { reason: 'wrong button', ...body }, as);
const listed = async (bill) => ok(await app.call('GET', `/bills/${bill.id}/payments`)).payments;
const onceOnly = (bill) => assert.equal(paidBills.filter((id) => id === bill.id).length, 1);

/** The rows, the bill and its list say the same, to the minor unit. */
function addsUp(billId, digits) {
  const units = (value) => Math.round(value * 10 ** digits);
  const sum = (list, field) => list.reduce((total, entry) => total + units(entry[field] || 0), 0);
  const bill = billRow(billId);
  assert.equal(sum(rows(billId), 'amount'), units(bill.paid_amount));
  assert.equal(sum(details(billId), 'amount'), units(bill.paid_amount));
  assert.equal(units(bill.paid_amount) + units(bill.balance), units(bill.total));
}

test('a split payment in INR, KWD and JPY adds up to the minor unit', async () => {
  for (const [currency, digits, price, first, cash, change] of [
    ['INR', 2, 1000, 333.33, 700, 33.33],
    ['KWD', 3, 10.005, 3.335, 7, 0.33],
    ['JPY', 0, 1000, 333, 700, 33],
  ]) {
    app.db.upsertSettings({ currency });
    const bill = await newBill(price);
    const part = ok(await pay(bill, { method: 'card', amount: first })).bill;
    assert.equal(part.payment_status, 'partial', currency);
    addsUp(bill.id, digits);
    assert.ok(!paidBills.includes(bill.id));
    const done = ok(await pay(bill, { method: 'cash', amount: cash }));
    assert.deepEqual([done.bill.payment_status, done.change], ['paid', change], currency);
    assert.deepEqual(rows(bill.id).map((row) => [row.kind, row.method]), [['payment', 'card'], ['payment', 'cash']]);
    addsUp(bill.id, digits);
    onceOnly(bill);
  }
  app.db.upsertSettings({ currency: 'INR' });
});

test('a row records who, when, the business day and the open cash day', async () => {
  const bill = await newBill(100);
  ok(await pay(bill, { method: 'card', amount: 10, transaction_id: 'ref-1', notes: 'desk' }));
  const [first] = rows(bill.id);
  const owner = sql("SELECT id FROM users WHERE role = 'owner'").get().id;
  assert.deepEqual([first.user_id, first.cash_day_id, first.transaction_id, first.note], [owner, null, 'ref-1', 'desk']);
  assert.match(first.business_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(!Number.isNaN(Date.parse(first.at)));
  const { lastInsertRowid: day } = sql(`INSERT INTO cash_days (number, business_date, opened_at, opened_by) VALUES (1, ?, ?, ?)`)
    .run(first.business_date, first.at, owner);
  ok(await pay(bill, { method: 'card' }, asCashier));
  assert.equal(rows(bill.id)[1].cash_day_id, day);
  assert.notEqual(rows(bill.id)[1].user_id, owner);
  sql('DELETE FROM cash_days').run();
});

test('cash pays the bill, then the tip, and the rest is change', async () => {
  const bill = await newBill(500);
  const paid = ok(await pay(bill, { method: 'cash', amount: 600, tip: 50 }));
  assert.deepEqual([paid.change, paid.bill.paid_amount], [50, 500]);
  assert.deepEqual([rows(bill.id)[0].amount, rows(bill.id)[0].tip], [500, 50]);
  assert.equal(details(bill.id)[0].tip, 50);
  addsUp(bill.id, 2);

  // Without an amount the bill and the tip are taken exactly; a short sum leaves less for the tip.
  const exact = await newBill(500);
  assert.equal(ok(await pay(exact, { method: 'cash', tip: 20 })).change, 0);
  assert.equal(rows(exact.id)[0].tip, 20);
  const short = await newBill(500);
  assert.equal(ok(await pay(short, { method: 'cash', amount: 510, tip: 20 })).change, 0);
  assert.equal(rows(short.id)[0].tip, 10);

  const card = await newBill(500);
  ok(await pay(card, { method: 'card', amount: 500, tip: 25.5 }));
  assert.deepEqual([rows(card.id)[0].amount, rows(card.id)[0].tip], [500, 25.5]);
  addsUp(card.id, 2);

  const other = await newBill(100);
  for (const bad of [{ tip: -1 }, { tip: 'ten' }, { amount: -5 }, { method: 'wallet', tip: 5 }, { method: 7 }, { client_request_id: 'a:b' }]) {
    assert.equal((await pay(other, { method: 'cash', ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal(rows(other.id).length, 0);
});

test('a tip after payment is a row of its own, and needs a paid bill', async () => {
  const bill = await newBill(100);
  assert.equal((await tip(bill, { method: 'cash', tip: 10 })).status, 409);
  ok(await pay(bill, { method: 'card' }));
  const before = billRow(bill.id);
  for (const bad of [{ tip: 0 }, { tip: -3 }, {}, { method: 'wallet', tip: 5 }]) {
    assert.equal((await tip(bill, { method: 'cash', ...bad })).status, 400, JSON.stringify(bad));
  }
  const body = { method: 'cash', tip: 10, client_request_id: 'tip-1' };
  ok(await tip(bill, body, asCashier));
  ok(await tip(bill, body, asCashier));
  assert.deepEqual(rows(bill.id).map((row) => [row.kind, row.method, row.amount, row.tip]), [['payment', 'card', 100, 0], ['tip', 'cash', 0, 10]]);
  assert.deepEqual(billRow(bill.id), before);
  assert.equal(sql("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'tip.added'").get().n, 1);
  assert.equal((await tip(bill, body, asStylist)).status, 403);
});

test('a repeated request makes one payment', async () => {
  const bill = await newBill(100);
  const part = { method: 'card', amount: 40, client_request_id: 'request-1' };
  const answers = await Promise.all([pay(bill, part), pay(bill, part)]);
  assert.deepEqual(answers.map((res) => res.status), [200, 200]);
  assert.equal(rows(bill.id).length, 1);
  assert.equal(billRow(bill.id).paid_amount, 40);

  const last = { method: 'cash', amount: 100, client_request_id: 'request-2' };
  const first = ok(await pay(bill, last));
  const again = ok(await pay(bill, last));
  assert.deepEqual([first.change, again.change], [40, 40]);
  assert.equal(rows(bill.id).length, 2);
  addsUp(bill.id, 2);
  onceOnly(bill);
  assert.equal((await pay(await newBill(100), last)).status, 409);
  assert.equal((await pay(bill, { method: 'cash' })).status, 400);
  assert.equal(rows(bill.id).length, 2);
});

test('a bill of zero is completed once, also by a discount that leaves nothing to pay', async () => {
  const free = await newBill(100);
  ok(await app.call('POST', `/bills/${free.id}/applyDiscount`, { type: 'percentage', value: 100 }));
  ok(await pay(free, { method: 'cash' }));
  assert.equal((await pay(free, { method: 'cash' })).status, 400);
  onceOnly(free);
  assert.equal(orderRow(free.order_id).status, 'completed');

  const settled = await newBill(100);
  ok(await pay(settled, { method: 'card', amount: 60 }));
  ok(await app.call('POST', `/bills/${settled.id}/applyDiscount`, { type: 'fixed', value: 40 }));
  assert.equal(billRow(settled.id).payment_status, 'paid');
  onceOnly(settled);
});

test('a paid ticket or bill cannot be reopened or paid again', async () => {
  const bill = await newBill(100);
  ok(await pay(bill, { method: 'cash' }));
  const order = orderRow(bill.order_id);
  for (const status of ['in-service', 'completed', 'cancelled']) {
    assert.equal((await app.call('PATCH', `/orders/${bill.order_id}/status`, { status })).status, 409, status);
  }
  assert.equal((await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'fixed', value: 10 })).status, 400);
  assert.equal((await pay(bill, { method: 'card', amount: 1 })).status, 400);
  assert.deepEqual(orderRow(bill.order_id), order);
  assert.equal(rows(bill.id).length, 1);
});

test('a wrong method is corrected by two rows, leaving the bill as paid', async () => {
  const bill = await newBill(100);
  ok(await pay(bill, { method: 'cash', tip: 5 }));
  const [paid] = await listed(bill);
  // As if yesterday's: the correction belongs to the same day.
  sql("UPDATE payments SET business_date = '2026-01-02', cash_day_id = 7 WHERE id = ?").run(paid.id);
  assert.equal((await correct(bill, paid, { method: 'card' }, asCashier)).status, 403);
  for (const bad of [{ method: 'cash' }, { method: 'wallet' }, { method: '' }, { method: 'card', reason: '  ' }]) {
    assert.equal((await correct(bill, paid, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await correct(bill, paid, { remove: true })).status, 409);

  ok(await correct(bill, paid, { method: 'card' }));
  ok(await correct(bill, paid, { method: 'card' }));
  assert.equal((await correct(bill, paid, { method: 'upi' })).status, 409);
  const after = rows(bill.id);
  assert.deepEqual(after.map((row) => [row.kind, row.method, row.amount, row.tip, row.business_date, row.cash_day_id]), [
    ['payment', 'cash', 100, 5, '2026-01-02', 7],
    ['correction', 'cash', -100, -5, '2026-01-02', 7],
    ['correction', 'card', 100, 5, '2026-01-02', 7],
  ]);
  assert.deepEqual((await listed(bill)).map((row) => row.stands), [false, false, true]);
  assert.deepEqual(details(bill.id).map((entry) => entry.method), ['card']);
  assert.equal(billRow(bill.id).payment_status, 'paid');
  addsUp(bill.id, 2);
  onceOnly(bill);
  const entry = sql("SELECT * FROM audit_log WHERE action = 'payment.corrected'").get();
  assert.deepEqual([entry.reason, entry.amount, entry.before, entry.after], ['wrong button', 105, '{"method":"cash"}', '{"method":"card"}']);

  // The replacement can itself be corrected.
  ok(await correct(bill, after[2], { method: 'upi' }));
  assert.deepEqual(details(bill.id).map((line) => line.method), ['upi']);
});

test('a payment on a part-paid bill can be removed', async () => {
  app.db.upsertSettings({ currency: 'KWD' });
  const bill = await newBill(10.005);
  ok(await pay(bill, { method: 'card', amount: 3.335 }));
  ok(await pay(bill, { method: 'cash', amount: 1.005 }));
  const [card, cash] = await listed(bill);
  ok(await correct(bill, card, { remove: true }));
  assert.deepEqual([billRow(bill.id).payment_status, billRow(bill.id).paid_amount, billRow(bill.id).balance], ['partial', 1.005, 9]);
  addsUp(bill.id, 3);
  ok(await correct(bill, cash, { remove: true }));
  ok(await correct(bill, cash, { remove: true }));
  assert.deepEqual([billRow(bill.id).payment_status, billRow(bill.id).paid_amount], ['unpaid', 0]);
  assert.equal(rows(bill.id).length, 4);
  addsUp(bill.id, 3);
  ok(await pay(bill, { method: 'card' }));
  addsUp(bill.id, 3);
  onceOnly(bill);
  app.db.upsertSettings({ currency: 'INR' });
});

test('only whoever takes money reads the payments of a bill', async () => {
  const bill = await newBill(100);
  assert.equal((await app.call('GET', `/bills/${bill.id}/payments`, undefined, asStylist)).status, 403);
  assert.deepEqual(ok(await app.call('GET', `/bills/${bill.id}/payments`, undefined, asCashier)).payments, []);
  assert.equal((await app.call('GET', '/bills/999999/payments')).status, 404);
});
