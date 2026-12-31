const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

test('in-app reports use the store business day and count every payment part', async (t) => {
  const app = await startApp(); // Asia/Kolkata
  t.after(() => app.close());
  const db = app.db.getDatabase();
  app.db.upsertSettings({ business_day_start_time: '05:00' }); // the day turns at 23:30 UTC
  db.prepare("INSERT INTO users (id, name, password, role, is_active) VALUES ('s1', 'Mina', '', 'stylist', 1)").run();
  let n = 0;
  const sale = (paidAt, payments, items) => {
    n += 1;
    const paid = payments.reduce((sum, p) => sum + p.amount, 0);
    const order = db.prepare("INSERT INTO orders (order_number, status, stylist_id, total, created_at) VALUES (?, 'completed', 's1', ?, ?)")
      .run(`T-${n}`, paid, paidAt).lastInsertRowid;
    db.prepare(`INSERT INTO bills (bill_number, order_id, total, paid_amount, payment_status, payment_details, paid_at, created_at)
      VALUES (?, ?, ?, ?, 'paid', ?, ?, ?)`).run(`B-${n}`, order, paid, paid, JSON.stringify(payments), paidAt, paidAt);
    for (const [name, qty, subtotal, status] of items) {
      db.prepare(`INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status)
        VALUES (?, ?, ?, 0, ?, ?, ?, ?)`).run(order, name, name, qty, subtotal, subtotal, status || 'served');
    }
  };
  sale('2026-12-09 23:29:59', [{ method: 'cash', amount: 100 }], [['Haircut', 1, 100]]);
  sale('2026-12-09T23:30:00.250Z', [{ method: 'cash', amount: 300 }, { method: 'upi', amount: 700 }],
    [['Haircut', 2, 600], ['Shampoo', 1, 400], ['Facial', 1, 500, 'cancelled']]);

  const get = async (path) => {
    const res = await app.call('GET', `/reports/${path}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body;
  };
  const { summary } = await get('summary?date=2026-12-10');
  assert.equal(summary.bills.collected, 1000);
  assert.equal(summary.orders.count, 1);
  assert.deepEqual(summary.topPaymentMethods, [{ method: 'upi', count: 1, total: 700 }, { method: 'cash', count: 1, total: 300 }]);

  const { summary: week, today } = await get('summary?start_date=2026-12-08&end_date=2026-12-10');
  assert.equal(week.bills.collected, 1100);
  assert.equal(week.orders.count, 2);
  assert.equal(week.start_date, '2026-12-08');
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
  const overDays = await get('staff-performance?start_date=2026-12-08&end_date=2026-12-10');
  assert.equal(overDays.performance.find((p) => p.id === 's1').total_sales, 1100);

  const sales = await get('sales?start_date=2026-12-08&end_date=2026-12-10');
  assert.deepEqual(sales.dailySales.map((d) => d.sales), [0, 100, 1000]);
  assert.equal(sales.summary.total_revenue, 1100);

  assert.deepEqual((await get('top-services?start_date=2026-12-10&end_date=2026-12-10')).topServices, [
    { product_name: 'Haircut', quantity: 2, revenue: 600 }, { product_name: 'Shampoo', quantity: 1, revenue: 400 },
  ]);
  const { performance } = await get('staff-performance?date=2026-12-10');
  const mina = performance.find((p) => p.id === 's1');
  assert.equal(mina.services_performed, 3);
  assert.equal(mina.total_sales, 1000);
  assert.equal(typeof (await get('daily-stats')).sales, 'number');

  // At 15:30 today, a week ago counts up to 15:30 when asked for the day so far.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T10:00:00Z') });
  sale('2026-11-13 09:59:00', [{ method: 'cash', amount: 40 }], [['Wax', 1, 40]]);
  sale('2026-11-13T10:01:00.000Z', [{ method: 'cash', amount: 60 }], [['Wax', 1, 60]]);
  const { summary: soFar } = await get('summary?date=2026-11-13&so_far=1');
  assert.equal(soFar.bills.collected, 40);
  assert.equal(soFar.orders.count, 1);
  assert.equal((await get('summary?date=2026-11-13')).summary.bills.collected, 100);
  t.mock.timers.reset();

  for (const path of ['summary?date=2026-02-30', 'summary?start_date=2026-12-10&end_date=2026-12-01', 'sales?start_date=2026-12-10&end_date=2026-12-01', 'top-services?start_date=x']) {
    assert.equal((await app.call('GET', `/reports/${path}`)).status, 400, path);
  }
});
