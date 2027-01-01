const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { businessDateForInstant } = require('../dist/shared/business-date');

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
    const bill = db.prepare('SELECT MAX(id) AS id FROM bills').get().id;
    const day = businessDateForInstant({ instant: app.db.parseDbTimestamp(paidAt), timezone: 'Asia/Kolkata', startTime: '05:00' });
    for (const p of payments) {
      db.prepare("INSERT INTO payments (bill_id, kind, method, amount, at, business_date) VALUES (?, 'payment', ?, ?, ?, ?)")
        .run(bill, p.method, p.amount, paidAt, day);
    }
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

for (const [currency, digits, price] of [['INR', 2, 100.01], ['KWD', 3, 10.001], ['JPY', 0, 1001]]) {
  test(`refunds count on their own day, tips not at all, and shares add up in ${currency}`, async (t) => {
    const app = await startApp();
    t.after(() => app.close());
    const db = app.db.getDatabase();
    app.db.upsertSettings({ currency, tax_registered: 'true', state_code: '29' });
    const units = (value) => Math.round(value * 10 ** digits);
    const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
    const get = async (path) => ok(await app.call('GET', `/reports/${path}`));
    for (const id of ['s1', 's2']) {
      db.prepare("INSERT INTO users (id, name, password, role, is_active) VALUES (?, ?, '', 'stylist', 1)").run(id, id);
    }

    const { product } = ok(await app.call('POST', '/products', { name: 'Colour', price, tax_type: 'exclusive', tax_rate: 18 }));
    const { order } = ok(await app.call('POST', '/orders', { items: [{ product_id: product.id, quantity: 3, performed_by_user_id: 's1' }] }));
    const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
    const item = db.prepare('SELECT id FROM order_items WHERE order_id = ?').get(order.id).id;
    for (const id of ['s1', 's2']) db.prepare('INSERT INTO order_item_staff (order_item_id, staff_id, share) VALUES (?, ?, 50)').run(item, id);
    ok(await app.call('POST', `/bills/${bill.id}/payment`, { method: 'card', amount: bill.total, tip: price }));

    const performed = async (day) => {
      const { performance } = await get(`staff-performance?date=${day}`);
      return ['s1', 's2'].map((id) => performance.find((p) => p.id === id).total_sales);
    };
    const { today } = await get('summary');
    const sold = await performed(today);
    // The two shares make the line; rounding the bill to whole rupees is nobody's work.
    assert.equal(units(sold[0]) + units(sold[1]), units(bill.total) - units(bill.round_off));
    assert.equal((await get('summary')).summary.bills.collected, bill.total);
    assert.deepEqual((await get('summary')).summary.topPaymentMethods, [{ method: 'card', count: 1, total: bill.total }]);

    // The sale was yesterday; the refund is today's, so today is below zero.
    const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
    const noon = `${yesterday} 07:00:00`;
    db.prepare('UPDATE payments SET business_date = ?, at = ?').run(yesterday, noon);
    db.prepare('UPDATE bills SET paid_at = ?').run(noon);
    const { refund } = ok(await app.call('POST', '/refunds', {
      bill_id: bill.id, client_request_id: 'r1', reason: 'not_satisfied',
      lines: [{ order_item_id: item, quantity: 1 }], back: [{ method: 'card', amount: Number((bill.total / 3).toFixed(digits)) }],
    }));

    const day = (await get('summary')).summary;
    assert.deepEqual([day.bills.count, day.bills.refunded, day.bills.collected], [0, refund.total, -refund.total]);
    const back = await performed(today);
    assert.equal(units(back[0]) + units(back[1]), units(refund.round_off) - units(refund.total));
    assert.deepEqual((await get('top-services')).topServices.map((s) => s.quantity), [-1]);
    const both = await performed(yesterday);
    assert.deepEqual(both, sold);

    const range = `start_date=${yesterday}&end_date=${today}`;
    const sales = await get(`sales?${range}`);
    assert.deepEqual(sales.dailySales.map((d) => d.sales), [bill.total, -refund.total]);
    assert.equal(units(sales.summary.total_revenue), units(bill.total) - units(refund.total));
    assert.equal(units(sales.byPaymentMethod[0].total), units(sales.summary.total_revenue));

    const register = async () => get(`register?from=${yesterday}&to=${today}`);
    const { rows, totals } = await register();
    assert.deepEqual(rows.map((row) => [row.kind, row.number, row.original_number, row.total]),
      [['bill', bill.bill_number, null, bill.total], ['credit_note', refund.number, bill.bill_number, -refund.total]]);
    for (const row of [...rows, totals]) {
      assert.equal(units(row.taxable) + units(row.tax) + units(row.tax_not_reduced ?? 0) + units(row.round_off), units(row.total));
      assert.equal(row.tax_breakdown.reduce((sum, part) => sum + units(part.amount), 0), units(row.tax));
    }
    assert.equal(units(totals.total), units(bill.total) - units(refund.total));
    assert.equal(units(totals.tax), units(bill.tax_amount) - units(refund.tax_amount));

    // A refund too late to lower tax leaves the tax of the bill standing.
    db.prepare('UPDATE refunds SET tax_adjustable = 0').run();
    const late = (await register()).totals;
    assert.deepEqual([units(late.tax), units(late.tax_not_reduced)], [units(bill.tax_amount), -units(refund.tax_amount)]);
    assert.equal(units(late.taxable) + units(late.tax) + units(late.tax_not_reduced) + units(late.round_off), units(late.total));
  });
}

test('the register and reports are for those who may see reports', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  for (const [role, status] of [['accountant', 200], ['cashier', 403], ['stylist', 403]]) {
    const email = `${role}@example.com`;
    app.db.getDatabase().prepare("INSERT INTO users (id, name, email, password, role, is_active) VALUES (?, ?, ?, ?, ?, 1)")
      .run(role, role, email, require('bcryptjs').hashSync('some-pass', 4), role);
    const token = (await app.call('POST', '/auth/login', { email, password: 'some-pass' }, '')).body.access_token;
    assert.equal((await app.call('GET', '/reports/register', undefined, token)).status, status, role);
  }
});
