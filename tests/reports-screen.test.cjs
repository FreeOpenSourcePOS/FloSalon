const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { salon } = require('./helpers/prepaid.cjs');
const { toCsv } = require('../dist/shared/csv');

const cents = (value) => Math.round(value * 100);
const noon = (day) => `${day} 07:00:00`;
const daysBefore = (day, days) => new Date(Date.parse(day) - days * 86_400_000).toISOString().slice(0, 10);

/** The tax report must be the register's tax, part by part. */
async function sameAsRegister(s, from, to) {
  const tax = await s.call('GET', `/reports/tax?from=${from}&to=${to}`);
  const { totals } = await s.call('GET', `/reports/register?from=${from}&to=${to}`);
  const key = (title, rate, amount) => `${title}|${rate}|${cents(amount)}`;
  assert.deepEqual(
    tax.rows.map((row) => key(row.title, row.rate, row.net)).sort(),
    totals.tax_breakdown.map((part) => key(part.title, part.rate, part.amount)).sort(),
  );
  assert.equal(cents(tax.totals.net), cents(totals.tax));
  for (const row of tax.rows) assert.equal(cents(row.tax) - cents(row.refunded), cents(row.net));
  return tax;
}

test('the tax report adds up to the register: CGST and SGST, inclusive and exclusive, a later refund, a voucher', async (t) => {
  const s = await salon();
  t.after(() => s.close());
  const cut = await s.service({ name: 'Cut', price: 1050, tax_type: 'inclusive', tax_rate: 5 });
  const colour = await s.service({ name: 'Colour', price: 1000, tax_type: 'exclusive', tax_rate: 18 });
  const { today } = await s.call('GET', '/reports/today');
  const earlier = daysBefore(today, 40);

  const first = await s.sale([{ product_id: cut.id, quantity: 1 }, { product_id: colour.id, quantity: 2 }]);
  s.sql('UPDATE payments SET business_date = ?, at = ?').run(earlier, noon(earlier));
  s.sql('UPDATE bills SET paid_at = ?').run(noon(earlier));

  const sold = await sameAsRegister(s, earlier, earlier);
  assert.deepEqual(sold.rows.map((row) => [row.title, row.rate, row.taxable, row.tax, row.refunded]), [
    ['CGST', 2.5, 1000, 25, 0], ['CGST', 9, 2000, 180, 0], ['SGST', 2.5, 1000, 25, 0], ['SGST', 9, 2000, 180, 0],
  ]);

  // One of the two colours goes back in a later period: the tax comes off there.
  await s.call('POST', '/refunds', {
    bill_id: first.bill.id, client_request_id: s.requestId(), reason: 'not_satisfied',
    lines: [{ order_item_id: first.items[1].id, quantity: 1 }], back: [{ method: 'cash', amount: 1180 }],
  });
  const later = await sameAsRegister(s, today, today);
  assert.deepEqual(later.rows.map((row) => [row.title, row.rate, row.taxable, row.tax, row.refunded, row.net]), [
    ['CGST', 9, -1000, 0, 90, -90], ['SGST', 9, -1000, 0, 90, -90],
  ]);
  const both = await sameAsRegister(s, earlier, today);
  assert.equal(both.totals.net, 230);

  // A voucher is taxed when used: selling one is not in the report.
  await s.sellVoucher(500, await s.client());
  assert.deepEqual((await sameAsRegister(s, today, today)).rows, later.rows);

  // A refund too late to lower tax is left out, as the register leaves it out.
  s.sql('UPDATE refunds SET tax_adjustable = 0').run();
  assert.deepEqual((await sameAsRegister(s, today, today)).rows, []);
});

test('tax an old bill does not name has the value of the lines it was charged on', async (t) => {
  const s = await salon();
  t.after(() => s.close());
  const cut = await s.service({ name: 'Cut', price: 1000, tax_type: 'exclusive', tax_rate: 18 });
  const comb = await s.service({ name: 'Comb', price: 50, tax_type: 'none', tax_rate: 0 });
  await s.sale([{ product_id: cut.id, quantity: 1 }, { product_id: comb.id, quantity: 1 }]);
  const { today } = await s.call('GET', '/reports/today');
  s.sql('UPDATE bills SET tax_breakdown = NULL').run();
  const row = ['Tax', 0, 1000, 180];
  const read = async () => (await sameAsRegister(s, today, today)).rows.map((part) => [part.title, part.rate, part.taxable, part.tax]);
  assert.deepEqual(await read(), [row]);
  s.sql('UPDATE order_items SET tax_breakdown = NULL').run();
  assert.deepEqual(await read(), [row]);
});

test('sales by day, services and products', async (t) => {
  const s = await salon();
  t.after(() => s.close());
  const cut = await s.service({ name: 'Cut', price: 500 });
  const shampoo = await s.service({ name: 'Shampoo', price: 300, kind: 'retail' });
  const { bill, items } = await s.sale([{ product_id: cut.id, quantity: 1 }, { product_id: shampoo.id, quantity: 2 }]);
  await s.call('POST', '/refunds', {
    bill_id: bill.id, client_request_id: s.requestId(), reason: 'not_satisfied',
    lines: [{ order_item_id: items[0].id, quantity: 1 }], back: [{ method: 'cash', amount: 500 }],
  });
  const { today } = await s.call('GET', '/reports/today');

  const { dailySales } = await s.call('GET', `/reports/sales?start_date=${today}&end_date=${today}`);
  assert.deepEqual(dailySales, [{ date: today, orders: 1, collected: 1100, refunded: 500, sales: 600 }]);
  assert.deepEqual((await s.call('GET', `/reports/items?from=${today}&to=${today}`)).items, [
    { name: 'Shampoo', kind: 'retail', quantity: 2, sales: 600 },
  ]);
  for (const path of ['items?from=x', 'tax?from=2026-12-02&to=2026-12-01', 'appointments?to=2026-02-30']) {
    assert.equal((await s.app.call('GET', `/reports/${path}`)).status, 400, path);
  }
});

test('appointments: a visit counts once for each person on it, and once in the total', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const db = app.db.getDatabase();
  for (const [id, name] of [['a', 'Asha R'], ['b', 'Bina']]) {
    db.prepare("INSERT INTO users (id, name, password, role, is_active) VALUES (?, ?, '', 'stylist', 1)").run(id, name);
    db.prepare("INSERT INTO staff (id, name, created_at, updated_at) VALUES (?, ?, '2026-12-01', '2026-12-01')").run(id, name);
  }
  let line = 0;
  const visit = (id, day, status, lines) => {
    db.prepare(`INSERT INTO appointments (id, customer_name, starts_at, duration_minutes, status, business_date, created_at, updated_at)
      VALUES (?, 'Meera', ?, 30, ?, ?, ?, ?)`).run(id, `${day}T06:00:00.000Z`, status, day, day, day);
    for (const [staff, state = 'pending'] of lines) {
      line += 1;
      db.prepare(`INSERT INTO appointment_services (id, appointment_id, sort_order, product_id, name, staff_id, status)
        VALUES (?, ?, ?, 'prod-1', 'Cut', ?, ?)`).run(`l${line}`, id, line, staff, state);
    }
  };
  visit('v1', '2026-12-10', 'done', [['a', 'done'], ['a', 'done'], ['b', 'done'], ['b', 'removed']]);
  visit('v2', '2026-12-10', 'booked', [['a'], ['b', 'removed']]);
  visit('v3', '2026-12-11', 'no_show', [['b']]);
  // Cancelled with its ticket: every line was taken off.
  visit('v4', '2026-12-11', 'cancelled', [['b', 'removed']]);
  visit('v5', '2026-12-11', 'booked', [[null]]);
  visit('out', '2026-12-12', 'done', [['a']]);

  const res = await app.call('GET', '/reports/appointments?from=2026-12-10&to=2026-12-11');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.rows, [
    { staff_id: 'a', name: 'Asha R', booked: 2, done: 1, cancelled: 0, no_show: 0 },
    { staff_id: 'b', name: 'Bina', booked: 3, done: 1, cancelled: 1, no_show: 1 },
    { staff_id: null, name: null, booked: 1, done: 0, cancelled: 0, no_show: 0 },
  ]);
  assert.deepEqual(res.body.totals, { booked: 5, done: 1, cancelled: 1, no_show: 1 });
});

test('numbers in a CSV file carry the decimals of the currency and stay numbers', () => {
  const amount = (value, decimals) => ({ value, decimals });
  assert.equal(
    toCsv([[amount(5, 2), amount(-5.1, 3), amount(1001, 0), -2, '-2', null]]),
    '\uFEFF5.00,-5.100,1001,-2,"\'-2",""\r\n',
  );
});
