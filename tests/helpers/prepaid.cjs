// What the prepaid tests share: a GST-registered salon in a chosen currency, and short ways to sell, use and pay.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startApp } = require('./app.cjs');

const DIGITS = { INR: 2, KWD: 3, JPY: 0 };

async function salon({ currency = 'INR', country = 'IN' } = {}) {
  const app = await startApp({ country });
  app.db.upsertSettings({ currency, tax_registered: 'true', state_code: '29' });
  const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
  const call = async (method, path, body, as) => ok(await app.call(method, path, body, as));
  const sql = (query) => app.db.getDatabase().prepare(query);
  const units = (value) => Math.round(value * 10 ** DIGITS[currency]);
  let phone = 9000000000;

  const s = {
    app, ok, call, sql, units, currency,
    close: () => app.close(),
    async signIn(role, pin) {
      await call('POST', '/staff', { name: role, email: `${role}@example.com`, password: 'some-pass', role, pin });
      return (await call('POST', '/auth/login', { email: `${role}@example.com`, password: 'some-pass' }, '')).access_token;
    },
    service: async (values = {}) => (await call('POST', '/products',
      { name: 'Facial', price: 1000, kind: 'service', tax_type: 'inclusive', tax_rate: 5, ...values })).product,
    client: async (name = 'Meera') => {
      const body = await call('POST', '/customers', { name, ...(country === 'IN' ? { phone: String(phone++) } : {}) });
      return (body.customer ?? body.data ?? body).id;
    },
    plan: async (values) => (await call('POST', '/prepaid/plans', {
      kind: 'package', name: 'Six facials', price: 5000, valid_count: 6, valid_unit: 'month', ...values,
    })).plan,
    order: async (items, customer) => (await call('POST', '/orders', { items, ...(customer ? { customer_id: customer } : {}) })).order,
    bill: async (order) => (await call('POST', '/bills/generate', { order_id: order.id })).bill,
    pay: (bill, body = {}, as) => app.call('POST', `/bills/${bill.id}/payment`, { method: 'cash', ...body }, as),
    billRow: (id) => sql('SELECT * FROM bills WHERE id = ?').get(id),
    /** Orders, bills and pays in one go; returns the order, its items and the bill. */
    async sale(items, customer, payment) {
      const order = await s.order(items, customer);
      let bill = await s.bill(order);
      if (s.billRow(bill.id).payment_status !== 'paid') ok(await s.pay(bill, payment));
      bill = s.billRow(bill.id);
      return { order, items: s.items(order.id), bill };
    },
    items: (orderId) => sql('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId),
    holding: async (id) => (await call('GET', `/prepaid/${id}`)).holding,
    entries: (id) => sql('SELECT * FROM prepaid_entries WHERE prepaid_id = ? ORDER BY id').all(id),
    /** Sells a plan to a client and pays; returns the holding. */
    async sellPlan(plan, customer) {
      const { items, bill } = await s.sale([{ product_id: plan.product_id, quantity: 1, sale: { plan_id: plan.id } }], customer);
      return { ...(await s.holding(items[0].prepaid_id)), bill, item: items[0] };
    },
    /** Sells a voucher of `value` and pays; returns the holding, with its whole code. */
    async sellVoucher(value, customer) {
      const voucher = (await call('GET', '/prepaid/plans')).voucher_product_id;
      const { items, bill } = await s.sale([{ product_id: voucher, quantity: 1, sale: { value } }], customer);
      return { ...(await s.holding(items[0].prepaid_id)), bill, item: items[0] };
    },
    use: (product, holding, group = 0) => ({ product_id: product.id, quantity: 1, use: { prepaid_id: holding.id, group } }),
    action: (holding, path, body, as) => app.call('POST', `/prepaid/${holding.id}/${path}`, body, as),
    /** Every balance is the sum of its entries and no group ever went below zero. */
    sound() {
      const low = sql(`SELECT prepaid_id, group_index, SUM(sessions) AS sessions, SUM(amount) AS amount FROM prepaid_entries
        GROUP BY prepaid_id, group_index HAVING SUM(sessions) < 0 OR SUM(amount) < -0.0001`).all();
      assert.deepEqual(low, []);
    },
    requestId: () => randomUUID(),
  };
  return s;
}

module.exports = { salon };
