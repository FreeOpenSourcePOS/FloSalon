// The activity log: one entry per action, no secrets in it, and for the owner alone (docs/design/money.md 9).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { startApp } = require('./helpers/app.cjs');

let app;
const as = {};
const ids = {};
const tokens = [];
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const call = async (method, route, body, who) => ok(await app.call(method, route, body, who && as[who]));

const SECRETS = {
  password: 'staff-pass-93', changed: 'changed-pass-55', recovered: 'recovered-pass-71', pin: '73918264', newPin: '64829173',
  recoveryPin: '915283', clientPhone: '9123456780', clientNote: 'ALLERGIC-TO-HENNA', staffPhone: '9988776655', staffEmail: 'desk-mail@example.com',
};

const last = () => sql('SELECT COALESCE(MAX(rowid), 0) AS n FROM audit_log').get().n;
const since = (mark) => sql('SELECT * FROM audit_log WHERE rowid > ? ORDER BY rowid').all(mark)
  .map((row) => ({ ...row, before: JSON.parse(row.before), after: JSON.parse(row.after) }));

/** Runs `work`, which must add exactly one entry, of `action`. */
async function one(action, work) {
  const mark = last();
  await work();
  const added = since(mark);
  assert.deepEqual(added.map((row) => row.action), [action]);
  return added[0];
}
async function none(work) {
  const mark = last();
  await work();
  assert.deepEqual(since(mark).map((row) => row.action), []);
}

const login = async (email, password) => {
  const token = ok(await app.call('POST', '/auth/login', { email, password }, '')).access_token;
  tokens.push(token);
  return token;
};

before(async () => {
  app = await startApp();
  tokens.push(app.token);
  ids.owner = sql('SELECT id FROM users').get().id;
  for (const [role, pin] of [['manager', SECRETS.pin], ['cashier', '22223333'], ['stylist', '']]) {
    const email = `${role}@example.com`;
    ids[role] = (await call('POST', '/staff', { name: role, email, password: SECRETS.password, role, pin })).staff.id;
    as[role] = await login(email, SECRETS.password);
  }
  // Open round the clock, so that a walk-in can always be started.
  for (let day = 0; day < 7; day++) sql('INSERT OR REPLACE INTO opening_hours (weekday, opens, closes, closed) VALUES (?, ?, ?, 0)').run(day, '00:00', '00:00');
  ids.client = (await call('POST', '/customers', { name: 'Priya', phone: SECRETS.clientPhone, notes: SECRETS.clientNote })).customer.id;
});
after(() => app.close());

const order = async (count = 1) => (await call('POST', '/orders', {
  customer_id: ids.client, items: Array.from({ length: count }, () => ({ product_id: 'prod-1' })),
})).order;
const billFor = async (ticket) => (await call('POST', '/bills/generate', { order_id: ticket.id })).bill;
const pay = (bill, body = {}) => call('POST', `/bills/${bill.id}/payment`, { method: 'cash', ...body });
const paymentOf = (bill) => sql('SELECT id FROM payments WHERE bill_id = ? ORDER BY id').get(bill.id).id;

test('money: discount, price, payment, tip, refund and points each write one entry', async () => {
  const ticket = await order();
  const bill = await billFor(ticket);
  const discount = await one('discount.set', () => call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'fixed', value: 20, reason: 'regular' }));
  assert.deepEqual([discount.user_name, discount.role, discount.amount, discount.reason], ['Asha', 'owner', 20, 'regular']);
  await one('approval.wrong_pin', () => app.call('POST', `/bills/${bill.id}/applyDiscount`,
    { type: 'fixed', value: 200, reason: 'friend', approval: { approver_id: ids.manager, pin: '00000000' } }, as.cashier));
  const price = await one('price.changed', () => call('POST', `/orders/${ticket.id}/items/${ticket.items[0].id}/price`, { price: 300, reason: 'agreed' }));
  assert.deepEqual([price.before.price, price.after.price], [350, 300]);

  const paid = await billFor(await order());
  await none(() => pay(paid));
  await one('payment.corrected', () => call('POST', `/bills/${paid.id}/payments/${paymentOf(paid)}/correct`, { method: 'card', reason: 'wrong button' }));
  await one('tip.added', () => call('POST', `/bills/${paid.id}/tip`, { method: 'cash', tip: 10 }));
  const { order_item_id } = sql('SELECT id AS order_item_id FROM order_items WHERE order_id = ?').get(paid.order_id);
  await one('refund.created', () => call('POST', '/refunds', {
    bill_id: paid.id, client_request_id: 'refund-1', reason: 'not_satisfied', lines: [{ order_item_id, quantity: 1 }],
    back: [{ method: 'card', amount: paid.total }],
  }));

  const part = await billFor(await order());
  await pay(part, { amount: 100 });
  await one('payment.removed', () => call('POST', `/bills/${part.id}/payments/${paymentOf(part)}/correct`, { remove: true, reason: 'not received' }));

  await one('points.adjusted', () => call('POST', `/customers/${ids.client}/points`, { points: 5, reason: 'welcome' }));
  sql('UPDATE customers SET loyalty_points = 999 WHERE id = ?').run(ids.client);
  await one('points.checked', () => call('POST', `/customers/${ids.client}/points/check`));
});

test('cancelling a ticket or one of its items, also from a visit', async () => {
  const ticket = await order(2);
  const item = `/order-items/${ticket.id}/items/${ticket.items[0].id}`;
  const cancelled = await one('line.cancelled', () => call('PATCH', `${item}/cancel`));
  assert.deepEqual([cancelled.entity, cancelled.entity_id, cancelled.amount > 0], ['order_item', String(ticket.items[0].id), true]);
  await none(() => call('PATCH', `${item}/cancel`));
  await one('line.restored', () => call('PATCH', `${item}/restore`));
  await one('line.cancelled', () => call('PATCH', `/orders/${ticket.id}/items/${ticket.items[0].id}/cancel`));
  const gone = await one('ticket.cancelled', () => call('PATCH', `/orders/${ticket.id}/status`, { status: 'cancelled', reason: 'client left' }));
  assert.deepEqual([gone.entity_id, gone.reason, gone.amount > 0], [String(ticket.id), 'client left', true]);

  const { appointment } = await call('POST', '/appointments/walk-in', {
    client_request_id: 'walk-1', customer_name: 'Walk-in', lines: [{ service_id: 'prod-1', staff_id: ids.stylist }],
  });
  await call('POST', `/appointments/${appointment.id}/lines/${appointment.lines[0].id}/start`, { book_anyway: true });
  const visit = (await call('GET', '/appointments?q=Walk-in')).appointments[0];
  const mark = last();
  await call('DELETE', `/appointments/${visit.id}/lines/${visit.lines[0].id}`, { version: visit.version, reason: 'changed mind' });
  assert.deepEqual(since(mark).map((row) => row.action), ['line.cancelled', 'ticket.cancelled']);
});

test('the cash day: open, entries, void, close and reopen', async () => {
  let day;
  await one('cash.opened', async () => { day = (await call('POST', '/cash/open', { opening_float: 500 })).day; });
  await one('cash.in', () => call('POST', '/cash/movements', { kind: 'in', amount: 50, note: 'change' }));
  await one('cash.out', () => call('POST', '/cash/movements', { kind: 'out', amount: 20, note: 'bank' }));
  let movement;
  await one('cash.expense', async () => { ({ movement } = await call('POST', '/cash/movements', { kind: 'expense', amount: 10, note: 'tea', category_id: sql('SELECT id FROM expense_categories').get().id })); });
  await one('cash.voided', () => call('POST', `/cash/movements/${movement.id}/void`, { reason: 'typed twice' }));
  await one('cash.closed', () => call('POST', `/cash/${day.id}/close`,
    { version: day.version, left_in_drawer: 0, counted: { cash: 0 }, reason: 'counted later' }));
  const { version } = await call('GET', `/cash/days/${day.id}`);
  await one('cash.reopened', () => call('POST', `/cash/${day.id}/reopen`, { version, reason: 'forgot a bill' }));
});

test('staff and sign-in: every change writes one entry, without contact details or PINs', async () => {
  let staff;
  const save = (action, method, suffix, body) => one(action, async () => {
    ({ staff } = await call(method, `/staff/${staff.id}${suffix}`, body && { version: staff.version, ...body }));
  });
  await one('staff.added', async () => { ({ staff } = await call('POST', '/staff', { name: 'Ravi', phone: SECRETS.staffPhone })); });

  const renamed = await save('staff.changed', 'PUT', '', { name: 'Ravi K', phone: '9871212345' });
  assert.deepEqual([renamed.before.name, renamed.after.name, renamed.after.phone], ['Ravi', 'Ravi K', '[REDACTED]']);
  await none(async () => { ({ staff } = await call('PUT', `/staff/${staff.id}`, { version: staff.version, name: 'Ravi K' })); });
  const priced = await save('staff.changed', 'PUT', '/services', { services: [{ service_id: 'prod-1', price: 500 }] });
  assert.deepEqual([priced.before.services, priced.after.services],
    [[], [{ service: 'Haircut', price: 500, duration_minutes: null, offered: true }]]);

  const given = await save('signin.given', 'PUT', '/signin', { role: 'stylist', email: SECRETS.staffEmail, password: SECRETS.password });
  assert.equal(given.after.role, 'stylist');
  const pin = await save('signin.changed', 'PUT', '/signin', { pin: SECRETS.newPin });
  assert.deepEqual([pin.before.pin_set, pin.after.pin_set, pin.after.pin], [false, true, '[REDACTED]']);
  const role = await save('signin.changed', 'PUT', '/signin', { role: 'manager' });
  assert.deepEqual([role.before.role, role.after.role], ['stylist', 'manager']);
  await save('signin.removed', 'DELETE', '/signin');
  await save('staff.left', 'POST', '/leave-salon', {});
  await save('staff.returned', 'POST', '/return', {});
  const deleted = await one('staff.deleted', () => call('DELETE', `/staff/${staff.id}`));
  assert.equal(deleted.before.name, 'Ravi K');

  await one('password.changed', async () => {
    tokens.push((await call('POST', '/auth/password/change', { current_password: SECRETS.password, password: SECRETS.changed }, 'stylist')).access_token);
  });
});

test('setup: prices, tax, loyalty, limits, other devices and phones', async () => {
  const price = await one('price.catalogue', () => call('PUT', '/products/prod-1', { price: 400 }));
  assert.deepEqual([price.before, price.after], [{ name: 'Haircut', price: 350 }, { name: 'Haircut', price: 400 }]);
  await none(() => call('PUT', '/products/prod-1', { price: 400, name: 'Haircut' }));
  const { addon_group } = await call('POST', '/addon-groups', { name: 'Extras', addons: [{ name: 'Oil', price: 10 }] });
  await one('price.addon', () => call('PUT', `/addon-groups/${addon_group.id}/addons/${addon_group.addons[0].id}`, { price: 15 }));

  const tax = await one('settings.tax', () => call('PUT', '/settings/tax', { tax_registered: true, gstin: '29BBBBB0000B1Z5', state_code: '29' }));
  assert.equal(tax.after.tax_number, '29BBBBB0000B1Z5');
  await one('settings.loyalty', () => call('PUT', '/settings/loyalty', { loyalty_enabled: true, loyalty_expiry_days: 90 }));
  await one('settings.loyalty', () => call('PUT', '/settings/loyalty_expiry_days', { value: '30' }));
  await none(() => call('PUT', '/settings/business', { business_name: 'New name' }));
  await one('discount_limits.change', () => call('PUT', '/discounts/limits', { limits: { cashier: 20 } }));
  await one('tax.pack', () => call('PUT', '/tax-packs/manual',
    { inclusive: false, categories: [{ label: 'GST', components: [{ label: 'GST', rate: 10 }] }], default_service_index: 0, default_product_index: 0 }));
  await one('tax.pack', () => call('POST', '/tax-packs/deactivate'));
  await none(() => call('POST', '/tax-packs/deactivate'));
  await one('network.access', () => call('PUT', '/settings/network-access', { enabled: true }));
  await none(() => call('PUT', '/settings/network-access', { enabled: true }));

  const { connectConnector } = require('../dist/main/services/connect/connector');
  const device = 'a'.repeat(32);
  Object.assign(connectConnector, {
    status: () => ({ pairing: null, attempt: { device_name: 'Desk phone' } }),
    decide: async () => {},
    listDevices: async () => [{ device_id: device, name: 'Desk phone' }],
    revokeDevice: async () => 1,
    openPairing: async () => ({}),
  });
  const paired = await one('phone.paired', () => call('POST', '/connect/pairing/decision', { attempt_id: 'x', approve: true }));
  assert.equal(paired.after.name, 'Desk phone');
  await none(() => call('POST', '/connect/pairing/decision', { attempt_id: 'x', approve: false }));
  await one('phone.revoked', () => call('DELETE', `/connect/devices/${device}`));
  await one('phone.revoked', () => call('DELETE', '/connect/devices'));
  await one('phone.revoked', () => call('POST', '/connect/pairing', { revoke_all: true }));
});

test('data: export, backup, download, import and restore', async () => {
  let data;
  await one('database.export', async () => { data = await call('GET', '/db/export'); });
  assert.ok(data.data.audit_log.some((row) => row.action === 'database.export'), 'the file says it was taken');
  await one('database.backup', () => call('GET', '/db/backup'));
  await one('database.download', async () => assert.equal((await app.call('GET', '/db/download')).status, 200));
  const folder = path.dirname(app.db.getDbPath());
  const { saveBackup } = require('../dist/main/services/backups');
  await one('database.download', () => saveBackup(path.join(folder, 'saved.db'), ids.owner));
  const imported = await one('database.import', () => call('POST', '/db/import', { data, overwrite: true }));
  assert.equal(imported.user_name, 'Asha');
  const mark = sql('SELECT COUNT(*) AS n FROM audit_log').get().n;
  assert.equal(app.db.restoreBackup(path.join(folder, 'saved.db'), ids.owner).success, true);
  assert.equal(sql('SELECT COUNT(*) AS n FROM audit_log').get().n, mark + 1);
  assert.equal(sql("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'database.restore'").get().n, 1);
});

test('only the owner reads the log, and nothing writes to it', async () => {
  for (const who of ['manager', 'cashier']) {
    for (const route of ['/audit', '/audit/export']) assert.equal((await app.call('GET', route, undefined, as[who])).status, 403, `${who} ${route}`);
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await app.call(method, '/audit', {})).status, 404, method);
});

test('the list is filtered, searched and paged', async () => {
  const get = (query) => call('GET', `/audit?${new URLSearchParams(query)}`);
  const all = await get({});
  assert.equal(all.total, sql('SELECT COUNT(*) AS n FROM audit_log').get().n);
  assert.ok(all.people.some((person) => person.name === 'Asha') && all.actions.includes('discount.set'));

  const added = await get({ action: 'staff.added' });
  assert.deepEqual([added.total, added.entries[0].subject], [4, 'Ravi'], 'a deleted person keeps the name written then');
  assert.equal((await get({ user: ids.cashier })).entries.every((entry) => entry.user_id === ids.cashier), true);
  assert.ok((await get({ q: 'Priya' })).entries.every((entry) => entry.entity === 'customer'));
  assert.ok((await get({ q: 'typed twice' })).total === 1);
  assert.equal((await get({ q: '100%_' })).total, 0);

  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(new Date());
  assert.equal((await get({ from: today, to: today })).total, all.total);
  assert.equal((await get({ to: '2000-01-01' })).total, 0);
  assert.equal((await app.call('GET', '/audit?from=yesterday')).status, 400);

  const { audit } = require('../dist/main/services/audit');
  for (let i = 0; i < 60; i++) audit({ userId: ids.owner, action: 'cash.in', entity: 'cash_movement', amount: i });
  const first = await get({});
  const second = await get({ page: 2 });
  assert.deepEqual([first.entries.length, first.pages, second.page, first.entries[0].amount], [50, Math.ceil(first.total / 50), 2, 59]);
  assert.ok(!first.entries.some((entry) => entry.id === second.entries[0].id));
  assert.equal((await call('GET', '/audit/export')).entries.length, first.total);
});

test('a cell of the download never becomes a formula', () => {
  const { toCsv } = require('../dist/shared/csv');
  assert.equal(toCsv([['=1+1', '+91', '-x', '@a', 'say "hi"', -50, null]]), '\uFEFF"\'=1+1","\'+91","\'-x","\'@a","say ""hi""",-50,""\r\n');
});

test('failed sign-ins are logged only as far as the rate limit lets them through', async () => {
  await call('PUT', '/auth/recovery-pin', { current_password: 'owner-pass', pin: SECRETS.recoveryPin });
  assert.equal(since(last() - 1)[0].action, 'recovery_pin.set');
  await one('signin.failed', () => app.call('POST', '/auth/recover-password',
    { identifier: 'owner@example.com', pin: '000001', password: SECRETS.recovered }, ''));
  await one('password.recovered', () => call('POST', '/auth/recover-password',
    { identifier: 'owner@example.com', pin: SECRETS.recoveryPin, password: SECRETS.recovered }));

  const mark = last();
  const statuses = [];
  for (let i = 0; i < 15; i++) {
    statuses.push((await app.call('POST', '/auth/login', { identifier: 'manager@example.com', password: `wrong-${SECRETS.password}` }, '')).status);
  }
  assert.ok(statuses.includes(429));
  const failed = since(mark);
  assert.equal(failed.length, statuses.filter((status) => status === 401).length);
  assert.deepEqual([failed[0].action, failed[0].entity_id, failed[0].user_id], ['signin.failed', ids.manager, null]);
});

test('no password, PIN, token, client phone or client note is anywhere in the log', () => {
  const log = JSON.stringify(sql('SELECT user_name, reason, before, after FROM audit_log').all());
  assert.ok(log.length > 1000);
  for (const [name, secret] of Object.entries(SECRETS)) assert.ok(!log.includes(secret), name);
  for (const secret of ['owner-pass', '482915', '22223333', ...tokens]) assert.ok(!log.includes(secret), secret);
  assert.ok(!/\$2[aby]\$/.test(log), 'no hashes');
});

test('every action the server writes has words on the screen', () => {
  // The type of `action` keeps this list complete: the build refuses an action that is not on it.
  const { AUDIT_ACTIONS } = require('../dist/shared/money-types');
  const { did } = require('../frontend/src/lib/i18n/messages/en.json').audit;
  assert.deepEqual(AUDIT_ACTIONS.filter((action) => typeof action.split('.').reduce((at, part) => at?.[part], did) !== 'string'), []);
});
