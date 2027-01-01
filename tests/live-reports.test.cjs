const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { runLiveReport } = require('../dist/main/services/live-reports');

const { businessDateForInstant } = require('../dist/shared/business-date');

const NOW = new Date('2026-12-10T12:00:00Z');
const strip = ({ meta, ...rest }) => rest;

test('live reports', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const db = app.db.getDatabase();
  let n = 0;
  let zone = { timezone: 'Asia/Kolkata', startTime: '05:00' };
  function sale({ paidAt, paid, tax = 0, discount = 0, payments, items = [], status = 'paid' }) {
    n += 1;
    const order = db.prepare("INSERT INTO orders (order_number, status) VALUES (?, 'completed')").run(`T-${n}`).lastInsertRowid;
    db.prepare(`INSERT INTO bills (bill_number, order_id, tax_amount, discount_amount, total, paid_amount, payment_status, payment_details, paid_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(`B-${n}`, order, tax, discount, paid, paid, status, typeof payments === 'string' ? payments : JSON.stringify(payments), paidAt);
    // The rows behind the list; a bill with an unreadable list has one of unknown method.
    const bill = db.prepare('SELECT MAX(id) AS id FROM bills').get().id;
    const at = paidAt ?? NOW.toISOString();
    for (const row of typeof payments === 'string' ? [{ method: 'unknown', amount: paid }] : [payments].flat()) {
      db.prepare("INSERT INTO payments (bill_id, kind, method, amount, at, business_date) VALUES (?, 'payment', ?, ?, ?, ?)")
        .run(bill, row.method, row.amount, at, businessDateForInstant({ instant: app.db.parseDbTimestamp(at), ...zone }));
    }
    for (const [id, name, quantity, subtotal, itemDiscount = 0, itemStatus = 'served'] of items) {
      db.prepare(`INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, discount_amount, total, status)
        VALUES (?, ?, ?, 0, ?, ?, ?, 0, ?)`).run(order, id, name, quantity, subtotal, itemDiscount, itemStatus);
    }
  }
  app.db.upsertSettings({ business_day_start_time: '05:00' }); // Asia/Kolkata: the day turns at 23:30 UTC

  // 9 December: the last second before the turn, stored in the SQLite form.
  sale({ paidAt: '2026-12-09 23:29:59', paid: 0.1, payments: [{ method: 'cash', amount: 0.1 }], items: [['p1', 'Haircut', 1, 0.1]] });
  // 10 December: the first second after it, in ISO form, paid by two methods in three parts.
  sale({
    paidAt: '2026-12-09T23:30:00.250Z', paid: 1000, tax: 180, discount: 50,
    payments: [{ method: 'cash', amount: 300 }, { method: 'upi', amount: 500.1 }, { method: 'cash', amount: 199.9 }],
    items: [['p1', 'Haircut', 2, 650, 20], ['p2', 'Shampoo', 1, 220], ['p3', 'Facial', 1, 600, 5, 'cancelled']],
  });
  sale({ paidAt: '2026-12-10T10:15:00.000Z', paid: 0.2, payments: { method: 'card', amount: 0.2 }, items: [['p1', 'Haircut', 1, 0.2]] });
  sale({ paidAt: '2026-12-10T10:20:00.000Z', paid: 0.1, payments: 'not json' });
  // Partly paid: the money counts when taken, the bill and its items once the balance is settled.
  sale({ paidAt: null, paid: 400, status: 'partial', payments: [{ method: 'cash', amount: 400 }], items: [['p2', 'Shampoo', 9, 900]] });

  const dashboard = runLiveReport({ view: 'dashboard' }, NOW);
  assert.deepEqual(dashboard.meta, {
    report_contract_version: 1, basis: 'daily-sales-export', view: 'dashboard', currency: 'INR', currency_symbol: '₹',
    fraction_digits: 2, timezone: 'Asia/Kolkata', business_day_start: '05:00', current_business_date: '2026-12-10',
    current_business_day_ends_at: '2026-12-10T23:30:00.000Z', from: '2026-12-10', to: '2026-12-10', generated_at: NOW.toISOString(),
    store_type: 'salon',
  });
  assert.deepEqual(strip(dashboard), {
    total_sales: 1400.3, bill_count: 3, avg_order_value: 466.77, total_tax: 180, total_discount: 70,
    payment_breakdown: { upi: 500.1, cash: 899.9, card: 0.2, unknown: 0.1 },
    top_items: [
      { name: 'Haircut', qty: 3, revenue: 650.2, price: 216.73 },
      { name: 'Shampoo', qty: 1, revenue: 220, price: 220 },
    ],
  });

  const hours = runLiveReport({ view: 'hourly' }, NOW).hours;
  assert.equal(hours.length, 24);
  assert.deepEqual(hours.filter((h) => h.bills), [
    { hour: '05:00', sales: 1000, bills: 1 },
    { hour: '15:00', sales: 0.3, bills: 2 },
  ]);
  assert.equal(hours[17].sales, 400);

  const sales = runLiveReport({ view: 'sales', from: '2026-12-08', to: '2026-12-10' }, NOW);
  assert.deepEqual(sales.data, [
    { period: '2026-12-08', total: 0, bill_count: 0 },
    { period: '2026-12-09', total: 0.1, bill_count: 1 },
    { period: '2026-12-10', total: 1400.3, bill_count: 3 },
  ]);
  assert.deepEqual(sales.totals, {
    bill_count: 4, total_sales: 1400.4, gross_sales: 1400.4, paid_amount: 1400.4, refunds_issued: 0,
    tax_amount: 180, total_tax: 180, discount_amount: 70, total_discount: 70, avg_order_value: 350.1,
  });
  const months = runLiveReport({ view: 'sales', from: '2026-11-20', to: '2026-12-10', group_by: 'month' }, NOW);
  assert.deepEqual(months.data.map((row) => [row.period, row.total]), [['2026-11-20', 0], ['2026-12-01', 1400.4]]);

  assert.deepEqual(runLiveReport({ view: 'items', range: 'last7', sort_by: 'qty', limit: '1' }, NOW).items, [
    { name: 'Haircut', qty_sold: 4, revenue: 650.3 },
  ]);
  assert.deepEqual(strip(runLiveReport({ view: 'payments', range: 'last7' }, NOW)), {
    total: 1400.4,
    breakdown: [
      { method: 'cash', amount: 900, count: 4, percent: 64.27 },
      { method: 'upi', amount: 500.1, count: 1, percent: 35.71 },
      { method: 'card', amount: 0.2, count: 1, percent: 0.01 },
      { method: 'unknown', amount: 0.1, count: 1, percent: 0.01 },
    ],
  });

  for (const query of [
    { view: 'nonsense' }, {}, { view: 'staff', limit: 5 }, { view: 'dashboard', from: '2026-12-01' }, { view: 'hourly', date: '2026-02-30' },
    { view: 'sales', from: '2026-12-10', to: '2026-12-01' }, { view: 'sales', from: '2024-01-01', to: '2026-12-01' },
    { view: 'items', limit: 101 }, { view: 'payments', group_by: 'day' },
  ]) assert.throws(() => runLiveReport(query, NOW), JSON.stringify(query));

  // Money by who collected it: a tip, a correction, a refund, and a payment from before the upgrade.
  db.exec('DELETE FROM order_items; DELETE FROM bills; DELETE FROM payments; DELETE FROM orders');
  for (const id of ['asha', 'ben']) db.prepare("INSERT INTO users (id, name, password, role, is_active) VALUES (?, ?, '', 'cashier', 1)").run(id, id);
  const ticket = db.prepare("INSERT INTO orders (order_number, status, user_id, created_at) VALUES (?, 'completed', ?, ?)");
  const first = ticket.run('S-1', 'asha', '2026-12-10 06:00:00').lastInsertRowid;
  ticket.run('S-2', 'asha', '2026-12-10 07:00:00');
  const bill = db.prepare("INSERT INTO bills (bill_number, order_id, total, payment_status) VALUES ('S-B', ?, 900, 'paid')").run(first).lastInsertRowid;
  const money = (kind, method, amount, userId, { tip = 0, request = null, day = '2026-12-10' } = {}) => db
    .prepare('INSERT INTO payments (bill_id, kind, method, amount, tip, at, business_date, user_id, client_request_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(bill, kind, method, amount, tip, `${day} 08:00:00`, day, userId, request).lastInsertRowid;
  const paid = money('payment', 'cash', 600, 'ben', { tip: 50 });
  money('correction', 'cash', -600, 'asha', { tip: -50, request: `correct:${paid}` });
  money('correction', 'card', 600, 'asha', { tip: 50, request: `instead:${paid}` });
  money('payment', 'cash', 300, null);
  money('tip', 'cash', 0, 'asha', { tip: 40 });
  money('refund', 'card', -100, 'asha');
  money('refund', 'card', -70, 'asha', { day: '2026-12-11' });

  const staff = runLiveReport({ view: 'staff', range: 'today' }, NOW);
  assert.equal(staff.meta.view, 'staff');
  assert.deepEqual(staff.totals, { collected: 900, refunded: 100, net: 800, bill_count: 1 });
  assert.deepEqual(staff.rows, [
    {
      staff_id: 'ben', name: 'ben', collected: 600, refunded: 0, net: 600, bill_count: 1, avg_ticket: 600,
      orders_taken: 0, estimated: false, payment_breakdown: { card: 600 },
    },
    {
      staff_id: 'asha', name: 'asha', collected: 300, refunded: 100, net: 200, bill_count: 1, avg_ticket: 200,
      orders_taken: 2, estimated: true, payment_breakdown: { cash: 300, card: -100 },
    },
  ]);

  // A day with only a refund is below zero.
  const after = runLiveReport({ view: 'sales', from: '2026-12-11', to: '2026-12-11' }, NOW);
  assert.deepEqual([after.totals.total_sales, after.totals.refunds_issued, after.totals.bill_count, after.totals.avg_order_value], [-70, 70, 0, 0]);
  assert.deepEqual(runLiveReport({ view: 'payments', from: '2026-12-11', to: '2026-12-11' }, NOW).breakdown,
    [{ method: 'card', amount: -70, count: 0, percent: 100 }]);

  // A currency without decimals.
  db.exec('DELETE FROM order_items; DELETE FROM bills; DELETE FROM payments');
  zone = { timezone: 'Asia/Tokyo', startTime: '05:00' };
  app.db.upsertSettings({ country: 'JP', currency: 'JPY', timezone: 'Asia/Tokyo' });
  sale({ paidAt: NOW.toISOString(), paid: 1001, payments: [{ method: 'cash', amount: 1001 }] });
  sale({ paidAt: NOW.toISOString(), paid: 500, payments: [{ method: 'cash', amount: 500 }] });
  const yen = runLiveReport({ view: 'dashboard' }, NOW);
  assert.equal(yen.meta.fraction_digits, 0);
  assert.equal(yen.total_sales, 1501);
  assert.equal(yen.avg_order_value, 751);
});
