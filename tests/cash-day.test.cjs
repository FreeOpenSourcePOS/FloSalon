// Day opening and closing: docs/design/money.md 3.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { renderDayReport } = require('../dist/main/printers/day-report');

let app, asCashier, asStylist, asManager;
before(async () => {
  app = await startApp();
  const signIn = async (role) => {
    ok(await app.call('POST', '/staff', { name: role, email: `${role}@example.com`, password: 'some-pass', role }));
    return ok(await app.call('POST', '/auth/login', { email: `${role}@example.com`, password: 'some-pass' }, '')).access_token;
  };
  asCashier = await signIn('cashier');
  asStylist = await signIn('stylist');
  asManager = await signIn('manager');
});
after(() => app.close());
beforeEach(() => {
  for (const table of ['cash_day_reports', 'cash_movements', 'tip_entries', 'payments', 'cash_days']) sql(`DELETE FROM ${table}`).run();
});

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const refused = (res, status, code) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  if (code) assert.equal(res.body.code, code);
};
const sql = (query) => app.db.getDatabase().prepare(query);
const call = (method, path, body, as) => app.call(method, path, body, as);
const open = async (float = 1000, as) => ok(await call('POST', '/cash/open', { opening_float: float }, as)).day;
const current = async () => ok(await call('GET', '/cash/current')).day;
const newBill = async (price) => {
  const { product } = ok(await call('POST', '/products', { name: 'Item', price }));
  const { order } = ok(await call('POST', '/orders', { items: [{ product_id: product.id }] }));
  return ok(await call('POST', '/bills/generate', { order_id: order.id })).bill;
};
const sell = async (price, method = 'cash', extra = {}) => {
  const bill = await newBill(price);
  return ok(await call('POST', `/bills/${bill.id}/payment`, { method, ...extra })).bill;
};
const expected = (day) => Object.fromEntries(day.report.methods.map((row) => [row.method, row.expected]));
const move = (body, as) => call('POST', '/cash/movements', body, as);
const category = (key) => sql('SELECT id FROM expense_categories WHERE key = ?').get(key).id;
const close = (day, body, as) => call('POST', `/cash/${day.id}/close`, { version: day.version, left_in_drawer: 0, ...body }, as);
const reopen = (view, body = {}, as) => call('POST', `/cash/${view.id}/reopen`, { version: view.version, reason: 'forgot a bill', ...body }, as);
const show = async (id, query = '') => ok(await call('GET', `/cash/days/${id}${query}`));
const correct = async (bill, method) => {
  const [row] = ok(await call('GET', `/bills/${bill.id}/payments`)).payments.filter((entry) => entry.stands);
  ok(await call('POST', `/bills/${bill.id}/payments/${row.id}/correct`, { method, reason: 'wrong button' }));
};
/** A row as another package writes it: refunds and payouts. */
const refundRow = (billId, method, amount, dayId) => sql(`INSERT INTO payments (bill_id, kind, method, amount, at, business_date, cash_day_id)
    VALUES (?, 'refund', ?, ?, ?, ?, ?)`).run(billId, method, -amount, app.db.now(), '2027-01-01', dayId);
const payoutRow = (amount, dayId) => sql(`INSERT INTO cash_movements (cash_day_id, kind, method, amount, business_date, at, user_id)
    VALUES (?, 'payout', 'cash', ?, ?, ?, (SELECT id FROM users WHERE role = 'owner'))`).run(dayId, amount, '2027-01-01', app.db.now());

test('a salon that never opens a day sells as before', async () => {
  const bill = await sell(100);
  assert.equal(bill.payment_status, 'paid');
  assert.equal(sql('SELECT cash_day_id FROM payments WHERE bill_id = ?').get(bill.id).cash_day_id, null);
  assert.equal(await current(), null);
});

test('expected per method: float, sales, tips, refunds, cash entries, drawer expenses and payouts', async () => {
  const day = await open(1000);
  const bill = await sell(500, 'cash', { amount: 600, tip: 50 });
  await sell(300, 'card', { tip: 20 });
  await sell(200, 'upi');
  ok(await move({ kind: 'in', amount: 100, note: 'change' }));
  ok(await move({ kind: 'out', amount: 400, note: 'to the bank' }));
  ok(await move({ kind: 'expense', amount: 60, category_id: category('supplies') }));
  ok(await move({ kind: 'expense', amount: 70, category_id: category('rent'), method: 'card' }));
  refundRow(bill.id, 'cash', 80, day.id);
  payoutRow(30, day.id);

  const now = await current();
  assert.deepEqual(expected(now), { cash: 1000 + 550 - 80 + 100 - 400 - 60 - 30, card: 320, upi: 200 });
  const { report } = now;
  assert.deepEqual([report.bills, report.gross, report.discounts, report.refunds, report.net], [3, 1000, 0, 80, 920]);
  assert.deepEqual(report.tips, [{ name: null, amount: 70 }]);
  assert.equal(report.entries.length, 5);
});

test('money taken with no day open is picked up by the next opening, and only then', async () => {
  const early = await sell(10);
  const yesterday = await sell(20);
  sql("UPDATE payments SET business_date = '2000-01-01', at = '2000-01-01 10:00:00' WHERE bill_id = ?").run(yesterday.id);
  // The first day ever takes today's only.
  const first = await open(0);
  assert.equal(expected(first).cash, 10);
  ok(await close(first, { counted: { cash: 10 } }));
  sql("UPDATE cash_days SET closed_at = '2001-01-01 00:00:00'").run();

  // Later days take whatever is newer than the last close, however old its date.
  await sell(30);
  sql("UPDATE payments SET business_date = '2001-06-01', at = '2001-06-01 10:00:00' WHERE amount = 30").run();
  const second = await open(0);
  assert.equal(expected(second).cash, 30);
  assert.equal(sql('SELECT cash_day_id FROM payments WHERE bill_id = ?').get(early.id).cash_day_id, first.id);
  assert.equal(sql('SELECT cash_day_id FROM payments WHERE bill_id = ?').get(yesterday.id).cash_day_id, null);
});

test('one day is open at a time, and repeating an entry records it once', async () => {
  await open(50);
  refused(await call('POST', '/cash/open', { opening_float: 1 }), 409, 'stale');
  refused(await call('POST', '/cash/open', { opening_float: -1 }), 400);
  const body = { kind: 'in', amount: 5, note: 'coins', client_request_id: 'once' };
  assert.equal(ok(await move(body)).movement.id, ok(await move(body)).movement.id);
  assert.equal(expected(await current()).cash, 55);
});

test('entries need an amount, a note or a category, and a day', async () => {
  refused(await move({ kind: 'in', amount: 5, note: 'x' }), 409);
  await open();
  refused(await move({ kind: 'in', amount: 0, note: 'x' }), 400);
  refused(await move({ kind: 'in', amount: 5 }), 400);
  refused(await move({ kind: 'expense', amount: 5 }), 400);
  refused(await move({ kind: 'payout', amount: 5, note: 'x' }), 400);
});

test('a voided entry stays listed and does not count; not after the close, not a payout', async () => {
  const day = await open(100);
  const { movement } = ok(await move({ kind: 'out', amount: 40, note: 'wrong' }));
  const voiding = (id, body = { reason: 'typed twice' }) => call('POST', `/cash/movements/${id}/void`, body);
  refused(await voiding(movement.id, {}), 400);
  ok(await voiding(movement.id));
  const now = await current();
  assert.equal(expected(now).cash, 100);
  assert.deepEqual([now.report.entries[0].voided, now.report.entries[0].void_reason], [true, 'typed twice']);

  const payout = payoutRow(10, day.id).lastInsertRowid;
  refused(await voiding(payout), 409);
  const kept = ok(await move({ kind: 'in', amount: 5, note: 'x' })).movement;
  ok(await close(day, { counted: { cash: 95 } }));
  refused(await voiding(kept.id), 409);
});

test('a difference needs a reason; left in drawer is suggested for the next day', async () => {
  const day = await open(1000);
  await sell(200, 'card');
  refused(await close(day, { counted: {} }), 400);
  refused(await close(day, { counted: { cash: 950 } }), 400, 'reason_needed');
  refused(await close(day, { counted: { cash: 1000, card: 199 } }), 400, 'reason_needed');
  refused(await close(day, { counted: { cash: 1000 }, left_in_drawer: 1001 }), 400);
  refused(await close(day, { counted: { cash: 1000, upi: 5 } }), 409);

  const view = ok(await close(day, { counted: { cash: 950 }, reason: 'change given short', left_in_drawer: 300 }));
  const [cash, card] = view.report.methods;
  assert.deepEqual([cash.counted, cash.difference, card.counted, card.difference], [950, -50, null, null]);
  assert.deepEqual([view.report.to_remove, view.report.difference_reason, view.report.revision], [650, 'change given short', 1]);
  assert.equal(ok(await call('GET', '/cash/current')).suggested_float, 300);
  assert.deepEqual(ok(await call('GET', '/cash/days')).days[0].differences, [{ method: 'cash', amount: -50 }]);
});

test('two desks closing: the second is told the day is stale', async () => {
  const day = await open(10);
  ok(await close(day, { counted: { cash: 10 } }));
  const second = await close(day, { counted: { cash: 10 } });
  refused(second, 409, 'stale');
  assert.equal(second.body.current.status, 'closed');
  assert.equal(sql('SELECT COUNT(*) AS n FROM cash_day_reports').get().n, 1);
});

test('reopening keeps the earlier report; owner or manager, latest day, none open', async () => {
  const day = await open(100);
  const first = ok(await close(day, { counted: { cash: 100 } }));
  assert.equal(first.can_reopen, true);
  // Sold after the close: the reopened day takes it.
  await sell(25);
  refused(await reopen(first, {}, asCashier), 403);
  refused(await reopen(first, { reason: '' }), 400);
  refused(await reopen(first, { version: 1 }), 409, 'stale');
  const again = ok(await reopen(first, {}, asManager)).day;
  assert.equal(expected(again).cash, 125);
  const second = ok(await close(again, { counted: { cash: 125 } }));
  assert.deepEqual([second.report.revision, second.revisions], [2, [1, 2]]);
  const kept = await show(day.id, '?revision=1');
  assert.deepEqual([kept.report.methods[0].expected, kept.reopen_reason, kept.can_reopen], [100, 'forgot a bill', false]);

  const later = await open(0);
  refused(await reopen(second), 409);
  ok(await close(later, { counted: { cash: 0 } }));
  refused(await reopen(second), 409);
});

test('a correction after the close leaves the report alone and shows beside it', async () => {
  const day = await open(0);
  const bill = await sell(500, 'cash');
  ok(await close(day, { counted: { cash: 500 } }));
  const stored = sql('SELECT report FROM cash_day_reports').get().report;
  const next = await open(0);
  await correct(bill, 'card');

  const view = await show(day.id);
  assert.equal(sql('SELECT report FROM cash_day_reports').get().report, stored);
  assert.deepEqual(view.changes, [{ method: 'cash', amount: -500 }, { method: 'card', amount: 500 }]);
  assert.equal(ok(await call('GET', '/cash/days')).days[0].changed, true);
  // The day open now is not touched.
  assert.deepEqual(expected(await current()), { cash: 0 });
  assert.equal((await current()).id, next.id);
});

test('a correction made with no day open follows its payment into the day', async () => {
  const bill = await sell(40, 'cash');
  await correct(bill, 'card');
  assert.deepEqual(expected(await open(0)), { cash: 0, card: 40 });
});

test('only those with the permission see or run the day; categories are the owner\'s and managers\'', async () => {
  const day = await open(0);
  for (const [method, path] of [['GET', '/cash/current'], ['POST', '/cash/open'], ['GET', '/cash/days'], ['GET', `/cash/days/${day.id}`],
    ['POST', '/cash/movements'], ['GET', '/cash/categories'], ['POST', `/cash/${day.id}/close`], ['POST', `/cash/${day.id}/reopen`]]) {
    refused(await call(method, path, method === 'POST' ? {} : undefined, asStylist), 403);
  }
  ok(await call('GET', '/cash/categories', undefined, asCashier));
  refused(await call('POST', '/cash/categories', { name: 'Flowers' }, asCashier), 403);
  const { categories } = ok(await call('POST', '/cash/categories', { name: 'Flowers' }, asManager));
  const added = categories.find((one) => one.name === 'Flowers');
  refused(await call('POST', '/cash/categories', { name: 'flowers' }), 409);
  ok(await call('PUT', `/cash/categories/${added.id}`, { is_active: false }));
  refused(await move({ kind: 'expense', amount: 1, category_id: added.id }), 400);
});

test('the printed report carries the count, in the store\'s language', async () => {
  const day = await open(100);
  ok(await move({ kind: 'expense', amount: 10, category_id: category('cleaning'), note: 'soap' }));
  const { report } = ok(await close(day, { counted: { cash: 85 }, reason: 'short' }));
  const render = (language) => renderDayReport({ report, changes: [{ method: 'cash', amount: -5 }], settings: { language, currency: 'INR', country: 'IN' }, latin: true });
  const text = render('en').lines.map((line) => `${line.text} ${line.right ?? ''}`).join('\n');
  for (const part of ['Day report', 'Expected', '90.00', 'Counted', '85.00', '-5.00', 'Reason: short', 'Expense, Cleaning', 'Changed after closing']) {
    assert.ok(text.includes(part), `${part}\n${text}`);
  }
  assert.ok(render('de').lines.some((line) => line.text === 'Tagesbericht'));
});
