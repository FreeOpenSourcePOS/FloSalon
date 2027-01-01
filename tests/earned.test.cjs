// Money received against revenue earned: docs/design/repeat-visits.md 7. Ledger rows are inserted directly.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { runLiveReport } = require('../dist/main/services/live-reports');
const { renderDayReport } = require('../dist/main/printers/day-report');

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const day = (n) => `2026-03-0${n}`;
/** Midday UTC, the same business day in the store's zone. `minute` orders what happens on it. */
const at = (n, minute = 0) => `${day(n)}T08:${String(minute).padStart(2, '0')}:00.000Z`;

function writer(app) {
  const db = app.db.getDatabase();
  const insert = (table, row) => db.prepare(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`)
    .run(...Object.values(row)).lastInsertRowid;
  const staff = db.prepare('SELECT id FROM staff LIMIT 1').get().id;
  const user = db.prepare('SELECT id FROM users LIMIT 1').get().id;
  insert('customers', { id: 'priya', name: 'Priya' });
  for (const [id, name, sells] of [['facial', 'Facial', null], ['cut', 'Haircut', null], ['clean', 'Clean-up', null],
    ['pack', 'Six facials', 'package'], ['gift', 'Gift voucher', 'voucher']]) {
    insert('products', { id, name, price: 0, sells });
  }
  let n = 0;

  /** A ticket and its bill; `paid` is when it was paid in full, null while it is not. */
  function ticket(lines, paid) {
    n += 1;
    const order = insert('orders', { order_number: `T-${n}`, status: paid ? 'completed' : 'pending' });
    const items = lines.map(([product, subtotal, taxType = 'inclusive']) => insert('order_items', {
      order_id: order, product_id: product, product_name: db.prepare('SELECT name FROM products WHERE id = ?').get(product).name,
      unit_price: subtotal, quantity: 1, subtotal, total: subtotal, tax_type: taxType, status: 'served', performed_by_user_id: staff,
    }));
    const total = lines.reduce((sum, line) => sum + line[1], 0);
    const bill = insert('bills', {
      bill_number: `B-${n}`, order_id: order, subtotal: total, total, paid_at: paid, payment_status: paid ? 'paid' : 'partial',
    });
    return { order, bill, items };
  }
  const pay = (bill, method, amount, n, { kind = 'payment', cashDay = null, refund = null, date = day(n), time = at(n) } = {}) =>
    insert('payments', { bill_id: bill, refund_id: refund, kind, method, amount, at: time, business_date: date, cash_day_id: cashDay, user_id: user });
  let holdings = 0;
  function holding(kind, extra = {}) {
    holdings += 1;
    const id = `holding-${holdings}`;
    insert('prepaid', { id, kind, name: kind, tax_at: 'sale', status: 'active', created_at: at(1), updated_at: at(1), ...extra });
    return id;
  }
  const entry = (holdingId, reason, amount, time, extra = {}) => insert('prepaid_entries', {
    prepaid_id: holdingId, reason, amount, base: amount, at: time, business_date: time.slice(0, 10), ...extra,
  });
  function refund(sale, n, amount, lines = [], { date = day(n), time = at(n) } = {}) {
    const id = insert('refunds', {
      number: `CN-${sale.bill}-${date}`, bill_id: sale.bill, order_id: sale.order, business_date: date, at: time, user_id: user,
      reason: 'wrong_entry', subtotal: amount, total: amount, document: JSON.stringify({ title: 'refund_receipt' }),
      client_request_id: `r-${sale.bill}-${date}`,
    });
    for (const [item, value] of lines) {
      insert('refund_lines', { refund_id: id, order_item_id: item, quantity: 0, amount: value, taxable: value });
    }
    return id;
  }
  return { db, insert, ticket, pay, holding, entry, refund, staff };
}

const figures = (received, paid_in_advance, used, earned) => ({ received, paid_in_advance, used, earned });

test('with nothing prepaid the new figures are left out', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { ticket, pay } = writer(app);
  const sale = ticket([['cut', 800]], at(1));
  pay(sale.bill, 'cash', 800, 1);

  const range = `start_date=${day(1)}&end_date=${day(1)}`;
  assert.equal('advance' in ok(await app.call('GET', `/reports/summary?${range}`)).summary, false);
  assert.equal('advance' in ok(await app.call('GET', `/reports/sales?${range}`)).summary, false);
  assert.equal('advance' in ok(await app.call('GET', '/reports/daily-stats')), false);
  const register = ok(await app.call('GET', `/reports/register?from=${day(1)}&to=${day(1)}`));
  assert.equal('advance' in register.totals || 'advance' in register.rows[0], false);
  assert.equal(register.totals.taxable, 800);
  assert.equal('advance' in ok(await app.call('POST', '/cash/open', { opening_float: 0 })).day.report, false);
  const report = ok(await app.call('GET', `/reports/prepaid?from=${day(1)}&to=${day(1)}`));
  assert.deepEqual([report.days, report.held], [[{ date: day(1), ...figures(800, 0, 0, 800) }], { valid: 0, expired: 0, clients: [] }]);
});

test('earned = received - paid in advance + used, per day and over a period', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { db, ticket, pay, holding, entry, refund, staff } = writer(app);

  // A package sale paid in two parts on two days.
  const pack = ticket([['pack', 1000]], at(2));
  pay(pack.bill, 'cash', 400, 1);
  pay(pack.bill, 'card', 600, 2);
  const first = holding('package', { customer_id: 'priya', sale_order_item_id: pack.items[0], sale_bill_id: pack.bill });
  entry(first, 'sold', 1000, at(2), { bill_id: pack.bill });

  // Sold and used on one ticket. The use is written when applied, before payment.
  const both = ticket([['pack', 600], ['facial', 0]], at(3, 30));
  pay(both.bill, 'cash', 600, 3);
  const second = holding('package', { customer_id: 'priya', ends_on: '2020-01-01' });
  entry(second, 'sold', 600, at(3, 30), { bill_id: both.bill });
  entry(second, 'used', -100, at(3), { order_item_id: both.items[1], base: -90 });

  // Used later: nothing to pay. Applied the day before it was paid.
  const later = ticket([['facial', 0, 'exclusive']], at(4));
  entry(second, 'used', -100, at(3), { order_item_id: later.items[0], base: -90 });
  // An item taken off again before payment.
  entry(second, 'used', -100, at(4), { order_item_id: later.items[0] });
  entry(second, 'give_back', 100, at(4), { order_item_id: later.items[0] });

  // A voucher sold, then spent with cash on a service. One voucher payment was corrected the day after.
  const gift = ticket([['gift', 500]], at(4));
  pay(gift.bill, 'cash', 500, 4);
  const voucher = holding('voucher', { tax_at: 'use', sale_order_item_id: gift.items[0], sale_bill_id: gift.bill });
  entry(voucher, 'sold', 500, at(4), { bill_id: gift.bill });
  const cut = ticket([['cut', 800]], at(4, 10));
  pay(cut.bill, 'prepaid_voucher', 300, 4);
  pay(cut.bill, 'cash', 500, 4);
  entry(voucher, 'used', -300, at(4, 10), { bill_id: cut.bill });
  entry(voucher, 'used', -50, at(4, 10), { bill_id: cut.bill });
  entry(voucher, 'give_back', 50, at(5), { bill_id: cut.bill });

  // A package taxed when used: the line carries the session value, paid by a row that is not money.
  const taxedLater = ticket([['clean', 200]], at(4));
  pay(taxedLater.bill, 'prepaid_package', 200, 4);
  const third = holding('package', { tax_at: 'use', status: 'pending' });
  entry(third, 'used', -200, at(4), { order_item_id: taxedLater.items[0] });

  // Given back by hand after payment.
  entry(second, 'give_back', 100, at(5), { order_item_id: later.items[0] });
  // Holds that are not paid, and a ticket cancelled with its hold given back: neither counts.
  const open = ticket([['facial', 0]], null);
  entry(second, 'used', -100, at(5), { order_item_id: open.items[0] });
  entry(second, 'used', -100, at(5), { order_item_id: open.items[0] });
  entry(second, 'give_back', 100, at(6), { order_item_id: open.items[0] });

  // The service is refunded, part to the voucher and part in cash; the unused first package is refunded, less a fee.
  const back = refund(cut, 6, 400);
  pay(cut.bill, 'prepaid_voucher', -300, 6, { kind: 'refund', refund: back });
  pay(cut.bill, 'cash', -100, 6, { kind: 'refund', refund: back });
  entry(voucher, 'give_back', 300, at(6), { bill_id: cut.bill, refund_id: back });
  const unused = refund(pack, 6, 400);
  pay(pack.bill, 'card', -400, 6, { kind: 'refund', refund: unused });
  entry(first, 'refund', -400, at(6), { bill_id: pack.bill, refund_id: unused });
  entry(first, 'cancel', -600, at(6), { bill_id: pack.bill });
  db.prepare("UPDATE prepaid SET status = 'cancelled' WHERE id = ?").run(first);

  const expected = [
    figures(400, 400, 0, 0),
    figures(600, 600, 0, 0),
    figures(600, 600, 100, 100),
    figures(1000, 500, 600, 1100),
    figures(0, 0, -100, -100),
    figures(-500, -400, -300, -400),
  ];
  const report = ok(await app.call('GET', `/reports/prepaid?from=${day(1)}&to=${day(6)}`));
  assert.deepEqual(report.days, expected.map((row, index) => ({ date: day(index + 1), ...row })));
  for (const row of report.days) assert.equal(row.earned, row.received - row.paid_in_advance + row.used, row.date);
  const period = figures(2100, 1700, 300, 700);
  for (const path of ['summary', 'sales']) {
    assert.deepEqual(ok(await app.call('GET', `/reports/${path}?start_date=${day(1)}&end_date=${day(6)}`)).summary.advance, period, path);
  }
  assert.deepEqual(report.held, {
    valid: 500, expired: 400,
    clients: [
      { customer_id: null, name: null, valid: 500, expired: 0 },
      { customer_id: 'priya', name: 'Priya', valid: 0, expired: 400 },
    ],
  });

  // Paying from a voucher or a package is not money, here or for RevFlo.
  const methods = ok(await app.call('GET', `/reports/sales?start_date=${day(4)}&end_date=${day(4)}`));
  assert.deepEqual(methods.byPaymentMethod, [{ method: 'cash', count: 2, total: 1000 }]);
  const live = runLiveReport({ view: 'payments', from: day(1), to: day(6) }, new Date('2026-03-10T00:00:00Z'));
  assert.equal(live.total, 2100);
  assert.deepEqual(live.breakdown.map((row) => row.method).sort(), ['card', 'cash']);
  const sales = runLiveReport({ view: 'sales', from: day(4), to: day(4) }, new Date('2026-03-10T00:00:00Z'));
  assert.equal(sales.totals.total_sales, 1000);
  assert.equal(JSON.stringify(sales).includes('advance'), false);

  // Top services and staff sales carry session value once; the sale of a package or voucher is not work.
  const range = `start_date=${day(1)}&end_date=${day(4)}`;
  assert.deepEqual(ok(await app.call('GET', `/reports/top-services?${range}`)).topServices.map((row) => [row.product_name, row.revenue]), [
    ['Haircut', 800], ['Clean-up', 200], ['Facial', 190],
  ]);
  const worked = async (query) => ok(await app.call('GET', `/reports/staff-performance?${query}`))
    .performance.find((person) => person.id === staff).total_sales;
  assert.equal(await worked(range), 1200);
  assert.equal(await worked(`date=${day(5)}`), -100);

  // The register lists a voucher taxed when used as an advance, outside taxable value.
  const register = async (n) => ok(await app.call('GET', `/reports/register?from=${day(n)}&to=${day(n)}`));
  const sold = await register(4);
  assert.deepEqual([sold.totals.total, sold.totals.advance, sold.totals.taxable], [1500, 500, 1000]);
  assert.deepEqual(sold.rows.filter((row) => row.advance).map((row) => [row.total, row.advance, row.taxable]), [[500, 500, 0]]);
  const returned = refund(gift, 7, 500, [[gift.items[0], 500]]);
  pay(gift.bill, 'cash', -500, 7, { kind: 'refund', refund: returned });
  const note = await register(7);
  assert.deepEqual([note.totals.total, note.totals.advance, note.totals.taxable], [-500, -500, 0]);
});

test('a sale paid in parts is paid in advance as the money comes in', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { db, ticket, pay, holding, entry } = writer(app);
  const days = async (from, to) => ok(await app.call('GET', `/reports/prepaid?from=${day(from)}&to=${day(to)}`)).days
    .map(({ date, ...row }) => row);

  // Two instalments: nothing is earned on either day, with no `sold` entry.
  const pack = ticket([['pack', 1000]], null);
  holding('package', { status: 'pending', sale_order_item_id: pack.items[0] });
  pay(pack.bill, 'cash', 400, 1);
  assert.deepEqual(await days(1, 1), [figures(400, 400, 0, 0)]);
  pay(pack.bill, 'card', 600, 2);
  assert.deepEqual(await days(1, 2), [figures(400, 400, 0, 0), figures(600, 600, 0, 0)]);

  // A package and a haircut on one bill, with a tip: the parts add up to the package exactly.
  const mixed = ticket([['pack', 1000], ['cut', 500]], at(4));
  pay(mixed.bill, 'cash', 500, 3);
  pay(mixed.bill, 'cash', 1000, 4);
  db.prepare('UPDATE payments SET tip = 50 WHERE bill_id = ?').run(mixed.bill);
  assert.deepEqual(await days(3, 4), [figures(500, 333.33, 0, 166.67), figures(1000, 666.67, 0, 333.33)]);

  // One instalment entered with the wrong method and corrected, then removed and the ticket cancelled.
  const wrong = ticket([['pack', 1000]], null);
  pay(wrong.bill, 'cash', 400, 5);
  pay(wrong.bill, 'cash', -400, 5, { kind: 'correction' });
  pay(wrong.bill, 'card', 400, 5, { kind: 'correction' });
  assert.deepEqual(await days(5, 5), [figures(400, 400, 0, 0)]);
  pay(wrong.bill, 'card', -400, 5, { kind: 'correction' });
  db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(wrong.order);
  assert.deepEqual(await days(5, 5), [figures(0, 0, 0, 0)]);

  // Bought with a voucher and cash: the voucher's part is used the day it pays, before the bill is paid in full.
  const bought = ticket([['pack', 600]], at(7));
  const voucher = holding('voucher', { tax_at: 'use' });
  pay(bought.bill, 'prepaid_voucher', 250, 6);
  entry(voucher, 'used', -250, at(6), { bill_id: bought.bill });
  pay(bought.bill, 'cash', 350, 7);
  assert.deepEqual(await days(6, 7), [figures(0, 250, 250, 0), figures(350, 350, 0, 0)]);
});

test('parts of a sale add up in currencies with no or three decimals', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { db, ticket, pay, holding } = writer(app);
  holding('package', { status: 'pending' });

  for (const [currency, n, part, value, advances] of [
    ['JPY', 1, 1000, 1000, [333, 334, 333]],
    ['KWD', 4, 1, 1, [0.333, 0.334, 0.333]],
  ]) {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('currency', ?)").run(currency);
    // A package and a haircut of twice its price, paid in three equal parts.
    const sale = ticket([['pack', value], ['cut', 2 * value]], null);
    [0, 1, 2].forEach((index) => pay(sale.bill, 'cash', part, n + index));
    const report = ok(await app.call('GET', `/reports/prepaid?from=${day(n)}&to=${day(n + 2)}`));
    assert.deepEqual(report.days.map((row) => row.paid_in_advance), advances, currency);
  }
});

test('day close lists vouchers and packages without counting them, and shows the figures of its day', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const { db, ticket, pay, holding, entry, refund } = writer(app);
  const now = () => new Date().toISOString();
  const opened = ok(await app.call('POST', '/cash/open', { opening_float: 100 })).day;
  const today = opened.report.business_date;
  const here = (extra = {}) => ({ cashDay: opened.id, date: today, time: now(), ...extra });

  const gift = ticket([['gift', 500]], now());
  pay(gift.bill, 'cash', 500, 0, here());
  const voucher = holding('voucher', { tax_at: 'use' });
  entry(voucher, 'sold', 500, now(), { bill_id: gift.bill });
  const cut = ticket([['cut', 800]], now());
  pay(cut.bill, 'prepaid_voucher', 300, 0, here());
  pay(cut.bill, 'upi', 500, 0, here());
  entry(voucher, 'used', -300, now(), { bill_id: cut.bill });
  const facial = ticket([['facial', 0]], now());
  pay(facial.bill, 'cash', 0, 0, here());
  const pack = holding('package');
  entry(pack, 'used', -100, now(), { order_item_id: facial.items[0] });
  const clean = ticket([['clean', 200]], now());
  pay(clean.bill, 'prepaid_package', 200, 0, here());
  // Paid before any of these days: its use is not today's.
  const old = ticket([['facial', 0]], at(1));
  pay(old.bill, 'cash', 0, 1);
  entry(pack, 'used', -999, at(1), { order_item_id: old.items[0] });

  const { report, version } = ok(await app.call('GET', '/cash/current')).day;
  assert.equal(report.net, 1000);
  assert.deepEqual(report.methods.map((row) => [row.method, row.expected]), [
    ['cash', 600], ['upi', 500], ['prepaid_package', 200], ['prepaid_voucher', 300],
  ]);
  assert.deepEqual(report.advance, figures(1000, 500, 400, 900));

  const close = (counted) => app.call('POST', `/cash/${opened.id}/close`, { version, left_in_drawer: 0, counted });
  assert.equal((await close({ cash: 600, prepaid_voucher: 300 })).status, 409);
  const closed = ok(await close({ cash: 600 })).report;
  assert.deepEqual(closed.advance, report.advance);
  assert.deepEqual(closed.methods.slice(2).map((row) => [row.counted, row.difference]), [[null, null], [null, null]]);
  const printed = renderDayReport({ report: closed, changes: [], settings: { language: 'en', currency: 'INR', country: 'IN' }, latin: true })
    .lines.map((line) => `${line.text}|${(line.right ?? '').replace(/[^\d.-]/g, '')}`);
  for (const line of ['Voucher|', 'Package|', 'Paid in advance|500.00', 'Used from advances|400.00', 'Earned|900.00']) {
    assert.ok(printed.includes(line), `${line}\n${printed.join('\n')}`);
  }

  // The next day: a line given back by hand, and a refund to the voucher, belong to it.
  const next = ok(await app.call('POST', '/cash/open', { opening_float: 0 })).day;
  const after = () => new Date(Date.parse(closed.closed_at) + 1000).toISOString();
  entry(pack, 'give_back', 100, after(), { order_item_id: facial.items[0] });
  const back = refund(cut, 0, 300, [], { date: today, time: after() });
  pay(cut.bill, 'prepaid_voucher', -300, 0, { kind: 'refund', refund: back, cashDay: next.id, date: today, time: after() });
  entry(voucher, 'give_back', 300, after(), { bill_id: cut.bill, refund_id: back });
  const current = ok(await app.call('GET', '/cash/current')).day.report;
  assert.deepEqual([current.net, current.refunds, current.advance], [0, 0, figures(0, 0, -400, -400)]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cash_day_reports').get().n, 1);
});
