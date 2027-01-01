// Random sequences of everything the desk can do with packages, memberships and vouchers, through the routes only,
// with the money checked after every step (docs/design/repeat-visits.md 2 to 7).
// PREPAID_SEED and PREPAID_STEPS repeat or widen a run.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { salon } = require('./helpers/prepaid.cjs');

const SEED = Number(process.env.PREPAID_SEED) || 20270101;
const STEPS = Number(process.env.PREPAID_STEPS) || 200;

function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (from, to) => from + Math.floor(next() * (to - from + 1));
  const pick = (list) => (list.length ? list[int(0, list.length - 1)] : undefined);
  return { next, int, pick, chance: (p) => next() < p };
}

// Currency, whether prices hold the tax, and when each kind is taxed (refused where the prices do not allow it).
const WORLDS = [
  { currency: 'INR', tax: 'inclusive', timing: { package: 'sale', membership: 'use', voucher: 'use' } },
  { currency: 'INR', tax: 'inclusive', timing: { package: 'use', membership: 'sale', voucher: 'sale' } },
  { currency: 'INR', tax: 'exclusive', timing: { package: 'sale', membership: 'sale', voucher: 'use' } },
  { currency: 'KWD', tax: 'inclusive', timing: { package: 'use', membership: 'use', voucher: 'sale' } },
  { currency: 'KWD', tax: 'exclusive', timing: { package: 'sale', membership: 'sale', voucher: 'use' } },
  { currency: 'JPY', tax: 'off', timing: { package: 'sale', membership: 'use', voucher: 'use' } },
  { currency: 'JPY', tax: 'inclusive', timing: { package: 'use', membership: 'sale', voucher: 'sale' } },
];

async function world(config, seed, steps) {
  const { currency } = config;
  const r = random(seed);
  const s = await salon({ currency });
  const digits = { INR: 2, KWD: 3, JPY: 0 }[currency];
  const u = (value) => s.units(value) + 0; // never -0
  const amount = (units) => Number((units / 10 ** digits).toFixed(digits));
  const rows = (query, ...args) => s.sql(query).all(...args);
  const row = (query, ...args) => s.sql(query).get(...args);
  const log = [];

  if (config.tax === 'off') s.app.db.upsertSettings({ tax_registered: 'false' });
  s.app.db.upsertSettings({ loyalty_enabled: 'true', loyalty_points_per_rs: '0.1', loyalty_redeem_value: '1' });

  /** Any refusal is fine; a fault of the server never is. */
  async function call(method, path, body) {
    const res = await s.app.call(method, path, body);
    log.push(`${method} ${path} ${body === undefined ? '' : JSON.stringify(body)} -> ${res.status} ${res.status >= 300 ? res.body?.error : ''}`);
    assert.ok(res.status < 500, `server fault: ${JSON.stringify(res.body)}`);
    return res;
  }

  const DUMPED = ['orders', 'order_items', 'bills', 'payments', 'refunds', 'refund_lines', 'prepaid', 'prepaid_entries', 'prepaid_people',
    'loyalty_ledger', 'commission_entries', 'tip_entries'];
  const dump = () => JSON.stringify(DUMPED.map((table) => rows(`SELECT * FROM ${table}`)));

  /** Sends a request with an id, and now and then once more: the second time nothing may change. */
  async function once(path, body) {
    const sent = { ...body, client_request_id: randomUUID() };
    const first = await call('POST', path, sent);
    if (first.status < 300 && r.chance(0.3)) {
      const before = dump();
      const again = await call('POST', path, sent);
      assert.ok(again.status < 300, `repeat of ${path} was refused: ${again.body?.error}`);
      assert.equal(dump(), before, `repeat of ${path} changed something`);
    }
    return first;
  }

  // ── The salon ─────────────────────────────────────────────────────────────
  await call('POST', '/cash/open', { opening_float: 0 });
  const taxed = { tax_type: config.tax === 'exclusive' ? 'exclusive' : 'inclusive', tax_rate: 5 };
  const price = { INR: [999.5, 450, 1200.25], KWD: [9.875, 4.5, 12.005], JPY: [3333, 1500, 4001] }[currency];
  const services = [];
  for (const [index, value] of price.entries()) services.push(await s.service({ name: `Service ${index}`, price: value, ...taxed }));
  const goods = await s.service({ name: 'Shampoo', kind: 'retail', price: price[1], ...taxed });
  await call('PUT', '/prepaid/settings', {
    tax_when_package: config.timing.package, tax_when_membership: config.timing.membership, tax_when_voucher: config.timing.voucher,
  });
  const staff = [];
  for (const role of ['stylist', 'assistant']) {
    await s.signIn(role);
    staff.push(row('SELECT id FROM users WHERE role = ?', role).id);
  }
  await call('PUT', '/pay/rules', { rule: { target: 'services', kind: 'percent', value: 10 } });
  await call('PUT', '/pay/rules', { rule: { target: 'products', kind: 'fixed', value: amount(u(price[1] / 10)) } });
  const plans = [
    await s.plan({ price: price[0] * 5, groups: [{ service_ids: [services[0].id], sessions: 3 }, { service_ids: [services[1].id, services[2].id], sessions: 4 }] }),
    await s.plan({ price: price[0] * 2, groups: [{ service_ids: [services[0].id, services[1].id], sessions: 3 }] }),
    await s.plan({ kind: 'membership', name: 'Gold', price: price[0] * 4, services_percent: 10, products_percent: 5,
      groups: [{ service_ids: [services[0].id], sessions: 2 }] }),
    await s.plan({ kind: 'membership', name: 'Club', price: price[1], services_percent: 15, groups: [] }),
  ];
  const voucherProduct = (await call('GET', '/prepaid/plans')).body.voucher_product_id;
  const clients = [];
  for (let n = 0; n < 4; n++) clients.push(await s.client(`Client ${n}`));

  // ── What there is to act on ───────────────────────────────────────────────
  const openOrders = () => rows(`SELECT o.* FROM orders o WHERE o.status <> 'cancelled'
    AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.order_id = o.id AND b.payment_status = 'paid')`);
  const paidBills = () => rows("SELECT * FROM bills WHERE payment_status = 'paid'");
  const holdings = (where = '1') => rows(`SELECT * FROM prepaid WHERE ${where}`);
  const itemsOf = (orderId) => rows('SELECT * FROM order_items WHERE order_id = ?', orderId);
  const versionOf = (id) => (r.chance(0.95) ? row('SELECT version FROM prepaid WHERE id = ?', id).version : 0);
  /** Mostly an active one, so that the action gets through. */
  const toActOn = () => r.pick(holdings(r.chance(0.85) ? "status = 'active'" : '1'));

  const serviceLine = () => ({ product_id: r.pick(services).id, quantity: r.chance(0.2) ? 2 : 1, performed_by_user_id: r.pick(staff) });
  const goodsLine = () => ({ product_id: goods.id, quantity: r.int(1, 2), performed_by_user_id: r.pick(staff) });
  const saleLine = () => {
    if (r.chance(0.35)) {
      return { product_id: voucherProduct, quantity: 1, sale: { value: amount(u(price[0] * r.int(1, 4)) + r.int(0, 99)) } };
    }
    const plan = r.pick(plans);
    return {
      product_id: plan.product_id, quantity: 1, sale: { plan_id: plan.id },
      ...(r.chance(0.2) ? { discount_amount: amount(u(plan.price / 10)) } : {}),
    };
  };
  const useLine = () => {
    const held = r.pick(holdings("kind <> 'voucher' AND status IN ('active', 'active', 'pending')"));
    if (!held) return serviceLine();
    const groups = JSON.parse(held.terms).groups;
    if (!groups.length) return serviceLine();
    const group = r.int(0, groups.length - 1);
    return {
      product_id: r.chance(0.9) ? r.pick(groups[group].service_ids) : r.pick(services).id, quantity: r.chance(0.15) ? 2 : 1,
      performed_by_user_id: r.pick(staff), use: { prepaid_id: held.id, group },
    };
  };
  const anyLine = () => {
    const roll = r.next();
    return roll < 0.3 ? serviceLine() : roll < 0.4 ? goodsLine() : roll < 0.65 ? saleLine() : useLine();
  };

  /** Points, a voucher, cash or card, part of the bill or all of it, with or without a tip. */
  function payment(bill) {
    const due = Math.max(0, u(bill.total) - u(bill.paid_amount || 0));
    const method = r.pick(['cash', 'cash', 'card', 'prepaid_voucher', 'prepaid_voucher', 'wallet']);
    const body = { method };
    const roll = r.next();
    if (roll < 0.35 && due > 1) body.amount = amount(r.int(1, due));
    else if (roll < 0.45) body.amount = amount(due);
    else if (roll < 0.5 && method === 'cash') body.amount = amount(due + r.int(0, 500));
    if (method === 'prepaid_voucher') {
      const held = r.pick(holdings("kind = 'voucher' AND status <> 'cancelled'"));
      body.code = held?.code ?? 'AAAA';
    }
    if (method !== 'wallet' && r.chance(0.2)) body.tip = amount(r.int(1, 5000));
    return body;
  }

  /** `back` for a refund of `sum` units: points and vouchers first, as the screen does, the rest in cash. */
  function moneyBack(methods, sum) {
    const back = [];
    let left = sum;
    for (const method of methods.filter((one) => ['wallet', 'prepaid_voucher'].includes(one.method))) {
      const part = Math.min(left, r.chance(0.85) ? u(method.left) : 0);
      if (part > 0) back.push({ method: method.method, amount: amount(part) });
      left -= part;
    }
    if (left > 0) back.push({ method: r.pick(['cash', 'card']), amount: amount(left) });
    return back;
  }

  async function refund(bill, everything) {
    const res = await call('GET', `/refunds/refundable/${bill.id}`);
    if (res.status !== 200) return;
    const open = res.body.lines.filter((line) => u(line.left) > 0);
    if (!open.length) return;
    const lines = (everything ? open : open.filter(() => r.chance(0.6))).map((line) => {
      const whole = everything || r.chance(0.6);
      return { order_item_id: line.order_item_id, quantity: whole ? line.left_quantity : 0, amount: whole ? line.left : amount(r.int(1, u(line.left))) };
    });
    if (!lines.length) return;
    let sum = lines.reduce((all, line) => all + u(line.amount), 0);
    // The whole bill takes its rounding along.
    const empties = res.body.lines.every((line) => u(line.left) === u(lines.find((one) => one.order_item_id === line.order_item_id)?.amount ?? 0));
    if (empties) sum = u(res.body.left);
    const body = { bill_id: bill.id, lines, reason: 'not_satisfied', back: moneyBack(res.body.methods, sum), return_tip: everything || r.chance(0.3) };
    const sent = { ...body, client_request_id: randomUUID() };
    let made = await call('POST', '/refunds', sent);
    // What a package paid goes back to it; the refusal says how much.
    if (made.status === 409 && made.body.package !== undefined) {
      const pack = u(made.body.package);
      sent.back = moneyBack(res.body.methods.filter((one) => one.method !== 'prepaid_package'), sum - pack);
      if (pack) sent.back.push({ method: 'prepaid_package', amount: amount(pack) });
      made = await call('POST', '/refunds', sent);
    }
    if (made.status < 300 && r.chance(0.3)) {
      const before = dump();
      assert.ok((await call('POST', '/refunds', sent)).status < 300);
      assert.equal(dump(), before, 'repeat of a refund changed something');
    }
    return made;
  }

  async function giveBack(held, itemId) {
    return once(`/prepaid/${held}/give-back`, { version: versionOf(held), order_item_id: itemId, reason: 'did not happen' });
  }

  // ── The steps ─────────────────────────────────────────────────────────────
  const actions = [
    [14, async () => {
      const items = [anyLine(), ...(r.chance(0.5) ? [anyLine()] : []), ...(r.chance(0.2) ? [anyLine()] : [])];
      // Mostly in the name of whoever holds what the ticket uses.
      const used = items.find((item) => item.use);
      const holder = used && row('SELECT customer_id FROM prepaid WHERE id = ?', used.use.prepaid_id).customer_id;
      const client = r.chance(0.75) && holder ? holder : r.chance(0.9) ? r.pick(clients) : undefined;
      await call('POST', '/orders', { items, customer_id: client, ...(items.some((i) => i.discount_amount) ? { discount_reason: 'offer' } : {}) });
    }],
    [7, async () => {
      const order = r.pick(openOrders());
      if (!order) return;
      // Sold and used on one ticket.
      const pending = r.pick(itemsOf(order.id).filter((item) => item.prepaid_id && item.prepaid_group === null));
      const held = pending && row("SELECT * FROM prepaid WHERE id = ? AND status = 'pending' AND kind <> 'voucher'", pending.prepaid_id);
      const groups = held ? JSON.parse(held.terms).groups : [];
      const line = groups.length && r.chance(0.6)
        ? { product_id: r.pick(groups[0].service_ids), quantity: 1, performed_by_user_id: r.pick(staff), use: { prepaid_id: held.id, group: 0 } }
        : anyLine();
      await call('POST', `/orders/${order.id}/items`, { items: [line], discount_reason: 'offer' });
    }],
    [7, async () => {
      const order = r.pick(openOrders());
      const item = order && r.pick(itemsOf(order.id));
      if (!item) return;
      if (r.chance(0.35)) return call('DELETE', `/orders/${order.id}/items/${item.id}/prepaid`);
      // Mostly a holding of the ticket's client that covers the line.
      const own = holdings("kind <> 'voucher' AND status IN ('active', 'pending')").flatMap((held) => JSON.parse(held.terms).groups
        .flatMap((group, index) => (held.customer_id === order.customer_id && group.service_ids.includes(item.product_id)
          ? [{ prepaid_id: held.id, group: index }] : [])));
      const use = own.length && r.chance(0.85) ? r.pick(own) : useLine().use;
      if (use) await call('PUT', `/orders/${order.id}/items/${item.id}/prepaid`, use);
    }],
    [6, async () => {
      const order = r.pick(openOrders());
      const item = order && r.pick(itemsOf(order.id));
      if (item) await call('PATCH', `/order-items/${order.id}/items/${item.id}/${item.status === 'cancelled' ? 'restore' : 'cancel'}`, {});
    }],
    [4, async () => {
      const order = r.pick(openOrders());
      const item = order && r.pick(itemsOf(order.id));
      if (item) await call('POST', `/orders/${order.id}/items/${item.id}/price`, { price: amount(r.int(0, u(price[2] * 2))), reason: 'agreed' });
    }],
    [3, async () => {
      const bill = r.pick(rows("SELECT * FROM bills WHERE payment_status <> 'paid'"));
      if (bill) await call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'percentage', value: r.pick([0, 5, 20, 100]), reason: 'offer' });
    }],
    [3, async () => {
      const order = r.pick(openOrders());
      if (order) await call('PATCH', `/orders/${order.id}/status`, { status: 'cancelled', reason: 'went home' });
    }],
    [26, async () => {
      const order = r.pick(openOrders());
      if (!order) return;
      const made = await call('POST', '/bills/generate', { order_id: order.id });
      if (made.status < 300) await once(`/bills/${made.body.bill.id}/payment`, payment(made.body.bill));
    }],
    [2, async () => {
      const bill = r.pick(paidBills());
      if (bill) await once(`/bills/${bill.id}/tip`, { method: r.pick(['cash', 'card']), tip: amount(r.int(1, 2000)) });
    }],
    [7, async () => {
      const paid = r.pick(rows("SELECT * FROM payments WHERE kind IN ('payment', 'correction') AND amount > 0"));
      if (!paid) return;
      const body = r.chance(0.5) ? { remove: true } : { method: r.pick(['cash', 'card', 'wallet', 'prepaid_voucher']) };
      if (body.method === 'prepaid_voucher') body.code = r.pick(holdings("kind = 'voucher' AND status = 'active'"))?.code ?? 'AAAA';
      const path = `/bills/${paid.bill_id}/payments/${paid.id}/correct`;
      const first = await call('POST', path, { ...body, reason: 'wrong' });
      if (first.status < 300 && r.chance(0.3)) {
        const before = dump();
        assert.ok((await call('POST', path, { ...body, reason: 'wrong' })).status < 300);
        assert.equal(dump(), before, 'repeat of a correction changed something');
      }
    }],
    [8, async () => {
      const bill = r.pick(paidBills());
      if (bill) await refund(bill, false);
    }],
    [5, async () => {
      const held = r.pick(holdings("status = 'active'"));
      if (!held) return;
      const body = { version: versionOf(held.id), reason: 'not_satisfied', fee: r.chance(0.3) ? amount(r.int(1, u(price[1]))) : 0, client_request_id: randomUUID() };
      const path = `/prepaid/${held.id}/refund`;
      const asked = await call('POST', path, { ...body, back: [] });
      if (asked.status !== 400 || asked.body.refund === undefined) return;
      const methods = (await call('GET', `/refunds/refundable/${held.sale_bill_id}`)).body.methods.filter((one) => one.method !== 'prepaid_package');
      const sent = { ...body, back: moneyBack(methods, u(asked.body.refund)) };
      const made = await call('POST', path, sent);
      if (made.status < 300 && r.chance(0.3)) {
        const before = dump();
        assert.ok((await call('POST', path, sent)).status < 300);
        assert.equal(dump(), before, 'repeat of a refund of the unused changed something');
      }
    }],
    [7, async () => {
      const used = r.pick(rows("SELECT prepaid_id, order_item_id FROM prepaid_entries WHERE reason = 'used' AND order_item_id IS NOT NULL"));
      if (used) await giveBack(used.prepaid_id, used.order_item_id);
    }],
    [3, async () => {
      const held = toActOn();
      if (!held) return;
      const body = { version: versionOf(held.id), reason: 'count' };
      if (held.kind === 'voucher') body.amount = amount(r.int(-u(price[0]), u(price[0])));
      else Object.assign(body, { group: r.chance(0.8) ? 0 : 1, sessions: r.pick([-3, -2, -1, 1, 2]) });
      await once(`/prepaid/${held.id}/adjust`, body);
    }],
    [6, async () => {
      const held = toActOn();
      if (!held) return;
      const roll = r.next();
      const version = versionOf(held.id);
      if (roll < 0.25) await call('POST', `/prepaid/${held.id}/extend`, { version, reason: 'asked', ends_on: r.pick([null, '2099-01-31']) });
      else if (roll < 0.45) await call('POST', `/prepaid/${held.id}/cancel`, { version, reason: 'left' });
      else if (roll < 0.75) await call('POST', `/prepaid/${held.id}/reissue`, { version, reason: 'lost' });
      else await call('POST', `/prepaid/${held.id}/people`, { version, customer_ids: [r.pick(clients)] });
    }],
    [1, async () => {
      if (clients.length < 2) return;
      const keep = r.pick(clients);
      const gone = r.pick(clients.filter((id) => id !== keep));
      if ((await call('POST', '/clients/merge', { keep_id: keep, merge_id: gone })).status < 300) {
        clients.splice(clients.indexOf(gone), 1);
        clients.push(await s.client(`Client ${log.length}`));
      }
    }],
    [2, async () => {
      await call('POST', `/customers/${r.pick(clients)}/points`, { points: r.int(-100, 3000), reason: 'welcome' });
    }],
    [2, async () => {
      const held = r.pick(holdings());
      if (held) assert.deepEqual((await call('POST', `/prepaid/${held.id}/check`, {})).body.problems, [], `check of ${held.id}`);
    }],
  ];
  const weight = actions.reduce((all, [w]) => all + w, 0);

  // ── What must hold after every step ───────────────────────────────────────
  const SALE = 'EXISTS (SELECT 1 FROM products p WHERE p.id = i.product_id AND p.sells IS NOT NULL)';

  function checkHoldings() {
    for (const held of holdings()) {
      const entries = rows('SELECT * FROM prepaid_entries WHERE prepaid_id = ? ORDER BY id', held.id);
      const groups = new Map();
      for (const entry of entries) {
        const so = groups.get(entry.group_index) ?? { sessions: 0, amount: 0 };
        groups.set(entry.group_index, { sessions: so.sessions + entry.sessions, amount: so.amount + u(entry.amount) });
      }
      const terms = JSON.parse(held.terms);
      for (const [group, sum] of groups) {
        const unpaid = held.status === 'pending' && group !== null ? terms.groups[group].sessions : 0;
        const what = `${held.kind} ${held.status} ${held.id} group ${group}: ${JSON.stringify(sum)}`;
        assert.ok(sum.sessions + unpaid >= 0 && sum.amount >= 0, `below zero: ${what}`);
        if (held.status === 'active' && held.kind !== 'voucher' && !sum.sessions) assert.equal(sum.amount, 0, `value without sessions: ${what}`);
        if (held.status === 'cancelled' || held.status === 'replaced') assert.deepEqual(sum, { sessions: 0, amount: 0 }, `closed, not empty: ${what}`);
        if (held.status === 'pending') assert.equal(sum.amount, 0, `pending with value: ${what}`);
      }
      if (held.status === 'pending') assert.ok(!entries.some((entry) => entry.reason === 'sold'), 'pending but sold');
    }
  }

  const taxSum = (json) => JSON.parse(json || '[]').reduce((all, part) => all + u(part.amount), 0);

  function checkBills() {
    for (const order of rows("SELECT * FROM orders WHERE status <> 'cancelled'")) {
      const items = rows("SELECT * FROM order_items WHERE order_id = ? AND status <> 'cancelled'", order.id);
      const lines = items.reduce((all, item) => all + u(item.total), 0);
      assert.equal(u(order.total), Math.max(0, lines - u(order.discount_amount || 0) + u(order.round_off || 0)), `total of order ${order.id}`);
      assert.equal(taxSum(order.tax_breakdown), u(order.tax_amount || 0), `tax of order ${order.id}`);
      assert.equal(items.reduce((all, item) => all + u(item.tax_amount || 0), 0), u(order.tax_amount || 0), `line taxes of order ${order.id}`);
      for (const item of items) assert.ok(u(item.total) >= 0 && u(item.prepaid_cover) >= 0, `line ${item.id} below zero`);
      const bill = row('SELECT * FROM bills WHERE order_id = ?', order.id);
      if (!bill) continue;
      assert.equal(u(bill.total), u(order.total), `bill ${bill.id} and its order`);
      const taken = rows("SELECT method, amount FROM payments WHERE bill_id = ? AND kind IN ('payment', 'correction')", bill.id);
      const paid = taken.reduce((all, one) => all + u(one.amount), 0);
      assert.equal(paid, u(bill.paid_amount || 0), `paid of bill ${bill.id}`);
      assert.ok(paid <= u(bill.total), `bill ${bill.id} paid ${paid} of ${u(bill.total)}`);
      if (bill.payment_status === 'paid') assert.equal(paid, u(bill.total), `bill ${bill.id} is paid`);
      else assert.ok(paid < u(bill.total) || u(bill.total) === 0, `bill ${bill.id} should be paid`);
      // Points buy nothing prepaid and a voucher buys no voucher.
      for (const [method, kind] of [['wallet', '%'], ['prepaid_voucher', 'voucher']]) {
        const sales = row(`SELECT COALESCE(SUM(i.total), 0) AS n FROM order_items i JOIN products p ON p.id = i.product_id
          WHERE i.order_id = ? AND i.status <> 'cancelled' AND p.sells LIKE ?`, order.id, kind).n;
        const by = taken.filter((one) => one.method === method).reduce((all, one) => all + u(one.amount), 0);
        if (sales && by) assert.ok(by <= u(bill.total) - u(sales), `bill ${bill.id}: ${method} bought something prepaid`);
      }
    }
    // Money methods share what money paid (the owner may give card money back in cash); the others go back as themselves.
    for (const net of rows(`SELECT bill_id, CASE WHEN method IN ('wallet', 'prepaid_voucher', 'prepaid_package') THEN method ELSE 'money' END AS way,
        SUM(amount) AS amount FROM payments GROUP BY bill_id, way`)) {
      assert.ok(u(net.amount) >= 0, `bill ${net.bill_id}: more back by ${net.way} than paid`);
    }
    for (const net of rows('SELECT bill_id, method, SUM(tip) AS tip FROM payments GROUP BY bill_id, method')) {
      assert.ok(u(net.tip) >= 0, `bill ${net.bill_id}: more tip back by ${net.method} than paid`);
    }
    for (const sum of rows('SELECT bill_id, SUM(total) AS total FROM refunds GROUP BY bill_id')) {
      assert.ok(u(sum.total) <= u(row('SELECT total FROM bills WHERE id = ?', sum.bill_id).total), `bill ${sum.bill_id} refunded too much`);
    }
    // A package pays no more than the sessions on the bill are worth.
    for (const net of rows("SELECT bill_id, SUM(amount) AS amount FROM payments WHERE method = 'prepaid_package' GROUP BY bill_id")) {
      const used = row(`SELECT COALESCE(-SUM(e.amount), 0) AS n FROM prepaid_entries e JOIN order_items i ON i.id = e.order_item_id
        JOIN bills b ON b.order_id = i.order_id WHERE b.id = ?`, net.bill_id).n;
      assert.ok(u(net.amount) <= u(used) + u(1), `bill ${net.bill_id}: the package paid ${u(net.amount)} for ${u(used)}`);
    }
  }

  const today = () => rows('SELECT business_date FROM payments UNION SELECT business_date FROM prepaid_entries LIMIT 1')[0]?.business_date;

  async function figures() {
    const day = today();
    if (!day) return null;
    const report = (await call('GET', `/reports/prepaid?from=${day}&to=${day}`)).body;
    const [one] = report.days;
    assert.equal(u(one.earned), u(one.received) - u(one.paid_in_advance) + u(one.used), 'earned');
    const money = row("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE method NOT IN ('prepaid_voucher', 'prepaid_package')").n;
    assert.equal(u(one.received), u(money), 'received');
    // The day that is open says the same.
    const { advance } = (await call('GET', '/cash/current')).body.day.report;
    // Left out while nothing prepaid exists.
    for (const key of advance ? ['received', 'paid_in_advance', 'used', 'earned'] : []) assert.equal(u(advance[key]), u(one[key]), `day close: ${key}`);
    return { report, one };
  }

  /** With every ticket closed: what was taken in advance and not used is exactly what is still held. */
  async function checkHeld() {
    for (const order of openOrders()) {
      const made = await call('POST', '/bills/generate', { order_id: order.id });
      const paid = made.status < 300 && await call('POST', `/bills/${made.body.bill.id}/payment`, { method: 'cash' });
      if (!paid || paid.status >= 300 || paid.body.bill.payment_status !== 'paid') {
        assert.fail(`ticket ${order.id} cannot be closed: ${paid ? paid.body.error : made.body.error}`);
      }
    }
    checkHoldings();
    checkBills();
    const answer = await figures();
    if (!answer) return;
    const { one } = answer;
    const left = u(row('SELECT COALESCE(SUM(amount), 0) AS n FROM prepaid_entries').n);
    const closed = u(row("SELECT COALESCE(SUM(amount), 0) AS n FROM prepaid_entries WHERE reason = 'cancel'").n);
    const adjusted = u(row("SELECT COALESCE(SUM(amount), 0) AS n FROM prepaid_entries WHERE reason = 'adjust'").n);
    assert.equal(u(one.paid_in_advance) - u(one.used), left - closed - adjusted, 'money made or lost');
    // Each holding was sold for what its line came to; a membership's sessions for no more than their list price.
    for (const held of holdings('sale_bill_id IS NOT NULL AND replaced_by IS NULL OR status = \'replaced\'')) {
      const sold = row("SELECT SUM(amount) AS n FROM prepaid_entries WHERE prepaid_id = ? AND reason = 'sold'", held.id).n;
      if (sold === null) continue;
      const net = (await call('GET', `/refunds/refundable/${held.sale_bill_id}`)).body.lines
        .find((line) => line.order_item_id === held.sale_order_item_id).net;
      const terms = JSON.parse(held.terms);
      const list = terms.groups.reduce((all, group, index) => all + group.sessions * u(terms.prices[index]), 0);
      assert.equal(u(sold), held.kind === 'membership' ? Math.min(u(net), list) : u(net), `sold value of ${held.kind} ${held.id}`);
    }
    // Staff sales and product sales agree with the bills, plus the value of sessions and vouchers taxed at their sale.
    let bills = 0;
    for (const bill of paidBills()) {
      const res = (await call('GET', `/refunds/refundable/${bill.id}`)).body;
      const sales = new Set(rows(`SELECT i.id FROM order_items i WHERE i.order_id = ? AND ${SALE}`, bill.order_id).map((item) => item.id));
      bills += res.lines.filter((line) => !sales.has(line.order_item_id)).reduce((all, line) => all + u(line.net), 0);
    }
    bills -= u(row(`SELECT COALESCE(SUM(l.amount), 0) AS n FROM refund_lines l JOIN order_items i ON i.id = l.order_item_id WHERE NOT ${SALE}`).n);
    const covered = u(row(`SELECT COALESCE(-SUM(e.amount), 0) AS n FROM prepaid_entries e JOIN prepaid p ON p.id = e.prepaid_id
      JOIN order_items i ON i.id = e.order_item_id JOIN bills b ON b.order_id = i.order_id AND b.payment_status = 'paid'
      WHERE p.tax_at = 'sale' AND e.reason IN ('used', 'give_back')`).n);
    const work = (await call('GET', `/reports/staff-performance?date=${today()}`)).body.performance;
    const sales = work.reduce((all, person) => all + u(person.total_sales), 0);
    assert.equal(sales, bills + covered, 'staff sales');
  }

  /** A few bills are refunded to the last unit: nothing of commission or tips may stay. */
  async function checkRefundedInFull() {
    for (const bill of paidBills().filter(() => r.chance(0.5))) {
      const made = await refund(bill, true);
      if (made && made.status >= 300) continue;
      const lines = (await call('GET', `/refunds/refundable/${bill.id}`)).body;
      if (lines.lines.some((line) => u(line.left) > 0)) continue;
      // Sessions that were not paid for at this bill are given back by hand.
      for (const use of rows(`SELECT DISTINCT e.prepaid_id, e.order_item_id FROM prepaid_entries e JOIN order_items i ON i.id = e.order_item_id
        WHERE i.order_id = ?`, bill.order_id)) await giveBack(use.prepaid_id, use.order_item_id);
      const standing = row(`SELECT COALESCE(-SUM(e.sessions), 0) AS sessions, COALESCE(-SUM(e.amount), 0) AS amount FROM prepaid_entries e
        JOIN order_items i ON i.id = e.order_item_id WHERE i.order_id = ?`, bill.order_id);
      if (standing.sessions || u(standing.amount)) continue;
      if (row(`SELECT 1 FROM order_items i WHERE i.order_id = ? AND ${SALE}`, bill.order_id)) continue;
      const points = row("SELECT COALESCE(SUM(points), 0) AS n FROM loyalty_ledger WHERE bill_id = ? AND reason IN ('earn', 'take_back')", bill.id).n;
      assert.equal(points, 0, `points earned are left on bill ${bill.id}`);
      // Lines that came to nothing are in no refund, so what was earned on them stays.
      const commission = rows(`SELECT order_item_id, staff_id, SUM(amount) AS amount FROM commission_entries WHERE bill_id = ?
        AND order_item_id IN (SELECT order_item_id FROM refund_lines) GROUP BY order_item_id, staff_id`, bill.id);
      // `ok`, as a sum of floats may come to minus zero.
      for (const sum of commission) assert.ok(u(sum.amount) === 0, `commission left on line ${sum.order_item_id} of bill ${bill.id}`);
      if (u(bill.total) > 0 && lines.methods.every((method) => u(method.left) === 0) && u(lines.tip) === 0) {
        assert.ok(u(row('SELECT COALESCE(SUM(amount), 0) AS n FROM tip_entries WHERE bill_id = ?', bill.id).n) === 0, `tip left on bill ${bill.id}`);
      }
    }
  }

  try {
    for (let step = 1; step <= steps; step++) {
      let at = r.int(1, weight);
      const [, action] = actions.find(([w]) => (at -= w) <= 0);
      await action();
      checkHoldings();
      checkBills();
      if (step % 20 === 0) await figures();
    }
    await checkHeld();
    await checkRefundedInFull();
    await checkHeld();
  } catch (error) {
    throw new Error(`PREPAID_SEED=${seed} PREPAID_STEPS=${steps} ${JSON.stringify(config)}\n${error.message}\n${log.slice(-Number(process.env.PREPAID_LOG || 25)).join('\n')}`,
      { cause: error });
  } finally {
    await s.close();
  }
}

for (const [index, config] of WORLDS.entries()) {
  test(`random prepaid, ${config.currency}, tax ${config.tax} #${index}`, () => world(config, SEED, STEPS));
}
