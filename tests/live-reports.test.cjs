const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { runLiveReport } = require('../dist/main/services/live-reports');

const NOW = new Date('2026-12-10T12:00:00Z');
const strip = ({ meta, ...rest }) => rest;

test('live reports', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const db = app.db.getDatabase();
  let n = 0;
  function sale({ paidAt, paid, tax = 0, discount = 0, payments, items = [], status = 'paid' }) {
    n += 1;
    const order = db.prepare("INSERT INTO orders (order_number, status) VALUES (?, 'completed')").run(`T-${n}`).lastInsertRowid;
    db.prepare(`INSERT INTO bills (bill_number, order_id, tax_amount, discount_amount, total, paid_amount, payment_status, payment_details, paid_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(`B-${n}`, order, tax, discount, paid, paid, status, typeof payments === 'string' ? payments : JSON.stringify(payments), paidAt);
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
  // Partly paid: not counted until the balance is settled.
  sale({ paidAt: null, paid: 400, status: 'partial', payments: [{ method: 'cash', amount: 400 }], items: [['p2', 'Shampoo', 9, 900]] });

  const dashboard = runLiveReport({ view: 'dashboard' }, NOW);
  assert.deepEqual(dashboard.meta, {
    report_contract_version: 1, basis: 'daily-sales-export', view: 'dashboard', currency: 'INR', currency_symbol: '₹',
    fraction_digits: 2, timezone: 'Asia/Kolkata', business_day_start: '05:00', current_business_date: '2026-12-10',
    current_business_day_ends_at: '2026-12-10T23:30:00.000Z', from: '2026-12-10', to: '2026-12-10', generated_at: NOW.toISOString(),
  });
  assert.deepEqual(strip(dashboard), {
    total_sales: 1000.3, bill_count: 3, avg_order_value: 333.43, total_tax: 180, total_discount: 70,
    payment_breakdown: { upi: 500.1, cash: 499.9, card: 0.2 },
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

  const sales = runLiveReport({ view: 'sales', from: '2026-12-08', to: '2026-12-10' }, NOW);
  assert.deepEqual(sales.data, [
    { period: '2026-12-08', total: 0, bill_count: 0 },
    { period: '2026-12-09', total: 0.1, bill_count: 1 },
    { period: '2026-12-10', total: 1000.3, bill_count: 3 },
  ]);
  assert.deepEqual(sales.totals, {
    bill_count: 4, total_sales: 1000.4, gross_sales: 1000.4, paid_amount: 1000.4, refunds_issued: 0,
    tax_amount: 180, total_tax: 180, discount_amount: 70, total_discount: 70, avg_order_value: 250.1,
  });
  const months = runLiveReport({ view: 'sales', from: '2026-11-20', to: '2026-12-10', group_by: 'month' }, NOW);
  assert.deepEqual(months.data.map((row) => [row.period, row.total]), [['2026-11-20', 0], ['2026-12-01', 1000.4]]);

  assert.deepEqual(runLiveReport({ view: 'items', range: 'last7', sort_by: 'qty', limit: '1' }, NOW).items, [
    { name: 'Haircut', qty_sold: 4, revenue: 650.3 },
  ]);
  assert.deepEqual(strip(runLiveReport({ view: 'payments', range: 'last7' }, NOW)), {
    total: 1000.4,
    breakdown: [
      { method: 'cash', amount: 500, count: 3, percent: 49.98 },
      { method: 'upi', amount: 500.1, count: 1, percent: 49.99 },
      { method: 'card', amount: 0.2, count: 1, percent: 0.02 },
    ].sort((a, b) => b.amount - a.amount),
  });

  for (const query of [
    { view: 'staff' }, {}, { view: 'dashboard', from: '2026-12-01' }, { view: 'hourly', date: '2026-02-30' },
    { view: 'sales', from: '2026-12-10', to: '2026-12-01' }, { view: 'sales', from: '2024-01-01', to: '2026-12-01' },
    { view: 'items', limit: 101 }, { view: 'payments', group_by: 'day' },
  ]) assert.throws(() => runLiveReport(query, NOW), JSON.stringify(query));

  // A currency without decimals.
  db.exec('DELETE FROM order_items; DELETE FROM bills');
  app.db.upsertSettings({ country: 'JP', currency: 'JPY', timezone: 'Asia/Tokyo' });
  sale({ paidAt: NOW.toISOString(), paid: 1001, payments: [{ method: 'cash', amount: 1001 }] });
  sale({ paidAt: NOW.toISOString(), paid: 500, payments: [{ method: 'cash', amount: 500 }] });
  const yen = runLiveReport({ view: 'dashboard' }, NOW);
  assert.equal(yen.meta.fraction_digits, 0);
  assert.equal(yen.total_sales, 1501);
  assert.equal(yen.avg_order_value, 751);
});
