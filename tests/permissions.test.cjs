// The tables of docs/design/money.md 8 and repeat-visits.md 10, and that the new roles get from every route what
// they say.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { startApp } = require('./helpers/app.cjs');
const { registerRoutes } = require('../dist/main/routes');
const { PERMISSIONS, ROLE_KEYS, roleHasPermission } = require('../dist/shared/permissions');

// One letter per role: owner, manager, front desk, service staff, assistant, accountant.
const TABLE = {
  'orders.use': 'YYYY--', 'orders.item.cancel': 'YY----', 'appointments.use': 'YYYYY-', 'appointments.manage': 'YYY---',
  'appointments.override': 'YY----', 'schedule.manage': 'YY----', 'bills.manage': 'YYY---', 'payments.correct': 'YY----',
  'refunds.view': 'YYY--Y', 'refunds.create': 'YY----', 'refunds.other-method': 'Y-----', 'cash.day': 'YYY---',
  'cash.view': 'YYY--Y', 'cash.reopen': 'YY----', 'tips.payout': 'YYY---', 'pay.own': 'YYYYY-', 'pay.view-all': 'YY---Y',
  'pay.manage': 'Y-----', 'audit.view': 'Y-----', 'customers.use': 'YYYYY-', 'customers.delete': 'YY----',
  'records.view-all': 'YYY---', 'reports.view': 'YY---Y', 'catalog.manage': 'YY----', 'staff.manage': 'YY----',
  'staff.privileged.manage': 'Y-----', 'settings.manage': 'YY----', 'tax.manage': 'YY----', 'printers.manage': 'YY----',
  'printers.print': 'YYYYYY', 'cloud.manage': 'Y-----', 'mobile-access.manage': 'YY----', 'support.use': 'YYYYYY',
  'database.manage': 'Y-----', 'network.manage': 'Y-----',
  'health.view': 'YYYYY-', 'health.edit': 'YYYY--', 'health.override': 'YY----', 'clients.merge': 'YY----',
  'prepaid.view': 'YYY--Y', 'prepaid.use': 'YYY---', 'prepaid.adjust': 'YY----', 'prepaid.cancel': 'Y-----',
  'prepaid.settings': 'Y-----',
  'stock.view': 'YY---Y', 'stock.manage': 'YY----',
};

// Every route of the API under the permission that decides it. 'signed-in' is open to every role, 'owner' is
// checked by the handler, and 'public' needs no session (or ends it) and is not called.
const ROUTES = {
  'public': `
    POST /auth/login | POST /auth/logout | POST /auth/recover-password
    GET /auth/setup/status | POST /auth/setup/restore | POST /auth/setup/initialize
  `,
  'owner': 'PUT /auth/recovery-pin',
  'signed-in': `
    POST /auth/tenants/select | POST /auth/refresh | GET /auth/me | POST /auth/password/change | GET /auth/recovery-pin
    GET /categories | GET /categories/:id | GET /products | GET /products/:id | GET /addon-groups | GET /addon-groups/:id
    GET /bills | GET /bills/:id | GET /bills/:id/prepaid | GET /customers/:id | GET /discounts/limits | POST /tax/preview
    GET /staff | GET /users
    GET /settings/regional
  `,
  'catalog.manage': `
    POST /categories | PUT /categories/:id | DELETE /categories/:id
    POST /products | PUT /products/:id | DELETE /products/:id
    POST /addon-groups | PUT /addon-groups/:id | DELETE /addon-groups/:id | POST /addon-groups/:groupId/addons
    PUT /addon-groups/:groupId/addons/:addonId | DELETE /addon-groups/:groupId/addons/:addonId
    POST /prepaid/plans | PUT /prepaid/plans/:id
  `,
  'orders.use': `
    GET /orders | GET /orders/:id | POST /orders | POST /orders/:id/items | PATCH /orders/:id/status | PATCH /order-items/:id/status
    GET /prepaid/plans
  `,
  'health.view': 'GET /clients/:id/alerts',
  'health.edit': `
    PUT /clients/:id/health | POST /clients/:id/health/withdraw | POST /clients/:id/patch-tests | PUT /clients/patch-tests/:id
  `,
  'stock.view': `
    GET /stock | GET /stock/moves | GET /stock/suppliers | GET /stock/purchases | GET /stock/purchases/:id
    GET /stock/counts | GET /stock/counts/:id
  `,
  'stock.manage': `
    POST /stock/adjust | POST /stock/suppliers | PUT /stock/suppliers/:id | POST /stock/purchases | POST /stock/purchases/:id/undo
    POST /stock/counts | PUT /stock/counts/:id/lines/:productId | POST /stock/counts/:id/finish | POST /stock/counts/:id/cancel
  `,
  'clients.merge': 'POST /clients/merge',
  'prepaid.view': 'GET /prepaid | GET /prepaid/:id | GET /prepaid/renewals | GET /prepaid/settings',
  'prepaid.use': `
    POST /prepaid/lookup | POST /prepaid/:id/people | POST /prepaid/:id/print | GET /prepaid/:id/share
    PUT /orders/:id/items/:itemId/prepaid | DELETE /orders/:id/items/:itemId/prepaid
  `,
  'prepaid.adjust': `
    POST /prepaid/:id/extend | POST /prepaid/:id/reissue | POST /prepaid/:id/adjust | POST /prepaid/:id/give-back
    POST /prepaid/:id/check | POST /prepaid/:id/refund
  `,
  'prepaid.cancel': 'POST /prepaid/:id/cancel',
  'prepaid.settings': 'PUT /prepaid/settings',
  'orders.item.cancel': `
    PATCH /orders/:orderId/items/:itemId/cancel | PATCH /orders/:orderId/items/:itemId/restore
    PATCH /order-items/:orderId/items/:itemId/cancel | PATCH /order-items/:orderId/items/:itemId/restore
  `,
  'bills.manage': `
    POST /orders/:id/items/:itemId/price | POST /bills/generate | GET /bills/:id/payments | POST /bills/:id/payment
    POST /bills/:id/tip | POST /bills/:id/applyDiscount | POST /refunds
    GET /pay/orders/:orderId/staff | PUT /pay/items/:itemId/staff | GET /pay/bills/:billId/tips | PUT /pay/bills/:billId/tips
  `,
  'appointments.use': `
    GET /appointments | PATCH /appointments/:id/status | GET /schedule
    POST /appointments/:id/lines/:lineId/start | POST /appointments/:id/lines/:lineId/done
    GET /clients/:id/formulas | POST /clients/:id/formulas | PUT /clients/formulas/:id | POST /clients/formulas/:id/copy
  `,
  'appointments.manage': `
    POST /appointments | PUT /appointments/:id | POST /appointments/:id/checkout | POST /appointments/check
    GET /appointments/:id | GET /appointments/:id/events |POST /appointments/walk-in | POST /appointments/:id/lines/:lineId/undo
    POST /appointments/:id/lines | DELETE /appointments/:id/lines/:lineId | POST /appointments/:id/products | GET /board
    GET /reminders | GET /reminders/follow-ups | POST /reminders/messages | DELETE /reminders/messages/:id
    GET /reminders/settings | PUT /reminders/clients/:id/no-follow-up
    GET /waitlist | GET /waitlist/matches | POST /waitlist | PUT /waitlist/:id | POST /waitlist/:id/close
    POST /waitlist/:id/reopen | GET /waitlist/:id/openings
    POST /appointments/series/check | POST /appointments/:id/repeat | POST /appointments/:id/series/cancel
  `,
  'schedule.manage': `
    PUT /schedule/hours | PUT /schedule/staff/:id/week | PUT /schedule/staff/:id/days/:date | DELETE /schedule/staff/:id/days/:date
    POST /schedule/blocks | PUT /schedule/blocks/:id | DELETE /schedule/blocks/:id
    POST /schedule/resources | PUT /schedule/resources/:id | DELETE /schedule/resources/:id
  `,
  'customers.use': 'POST /customers | GET /crm/lookup | GET /clients/:id/card | GET /clients/:id/visits',
  'records.view-all': `
    GET /customers | GET /customers/search | GET /customers/:id/wallet | PUT /customers/:id | GET /customers-search
  `,
  'customers.delete': 'DELETE /customers/:id | DELETE /customers/admin/cleanup',
  'payments.correct': 'POST /bills/:id/payments/:paymentId/correct | POST /customers/:id/points | POST /customers/:id/points/check',
  'refunds.view': 'GET /refunds | GET /refunds/refundable/:billId | GET /refunds/:id | POST /refunds/:id/print',
  'cash.day': `
    GET /cash/current | POST /cash/open | POST /cash/movements | POST /cash/movements/:id/void
    GET /cash/categories | POST /cash/categories | PUT /cash/categories/:id | POST /cash/:id/close
  `,
  'cash.view': 'GET /cash/days | GET /cash/days/:id | POST /cash/days/:id/print',
  'cash.reopen': 'POST /cash/:id/reopen',
  'pay.own': 'GET /pay/mine',
  'pay.view-all': 'GET /pay | GET /pay/:staffId',
  'pay.manage': 'GET /pay/rules | PUT /pay/rules | POST /pay/adjustments | POST /pay/payouts/:id/cancel',
  'tips.payout': 'GET /pay/tips | POST /pay/payouts',
  'audit.view': 'GET /audit | GET /audit/export',
  'reports.view': `
    GET /reports/daily-stats | GET /reports/summary | GET /reports/sales | GET /reports/staff-performance
    GET /reports/top-services | GET /reports/register | GET /reports/prepaid | GET /reports/today
    GET /reports/items | GET /reports/tax | GET /reports/appointments
  `,
  'staff.manage': ['/staff', '/users'].map((base) => `
    GET ${base}/:id | POST ${base} | PUT ${base}/:id | DELETE ${base}/:id | PUT ${base}/:id/signin | DELETE ${base}/:id/signin
    POST ${base}/:id/leave-salon | POST ${base}/:id/return | GET ${base}/:id/services | PUT ${base}/:id/services
  `).join(''),
  'settings.manage': `
    PUT /discounts/limits | PUT /reminders/settings | PUT /settings/business | PUT /settings/loyalty | PUT /settings/offline-mode | PUT /settings/:key
    GET /settings | GET /settings/:key | GET /settings/business | GET /settings/loyalty | GET /settings/offline-mode
    GET /support-ticket | POST /support-ticket/retry
  `,
  'network.manage': 'GET /settings/network-access | PUT /settings/network-access',
  'printers.print': `
    GET /printers | GET /printers/:id | POST /printers/print-bill | POST /printers/print-bill/:billId/printed
    POST /print/service-slip/:id
  `,
  'printers.manage': `
    GET /printers/profiles | GET /printers/detect | GET /printers/discover | GET /printers/:id/status
    POST /printers | PUT /printers/:id | DELETE /printers/:id
    POST /printers/:id/set-default | POST /printers/:id/test | POST /printers/:id/open-drawer
  `,
  'cloud.manage': 'PUT /connect/enabled | PUT /connect/server',
  'mobile-access.manage': `
    GET /connect/status | POST /connect/pairing | POST /connect/pairing/decision
    GET /connect/devices | DELETE /connect/devices/:deviceId | DELETE /connect/devices
  `,
  'support.use': 'GET /support-ticket/profile | GET /support-ticket/:id/status | POST /support-ticket',
  'tax.manage': `
    GET /settings/tax | PUT /settings/tax | GET /tax-packs | POST /tax-packs/activate |POST /tax-packs/deactivate | PUT /tax-packs/manual | POST /tax-packs/check-updates
  `,
  'database.manage': 'GET /db/export | POST /db/import | GET /db/backup | GET /db/download | GET /db/tables',
};
const listed = Object.entries(ROUTES).flatMap(([permission, text]) =>
  text.split(/[|\n]/).map((entry) => entry.trim()).filter(Boolean).map((entry) => [permission, ...entry.split(' ')]));

/** What the app really serves, as `METHOD /path`. */
function servedRoutes() {
  const served = express();
  registerRoutes(served);
  const walk = (stack, prefix) => stack.flatMap((layer) => {
    if (layer.route) {
      const path = (prefix + layer.route.path).replace(/^\/api/, '').replace(/\/$/, '');
      return Object.keys(layer.route.methods).map((method) => `${method.toUpperCase()} ${path}`);
    }
    if (layer.name !== 'router') return [];
    const mount = layer.regexp.source.replace('^', '').replace('\\/?(?=\\/|$)', '').replaceAll('\\/', '/');
    return walk(layer.handle.stack, prefix + mount);
  });
  return walk(served._router.stack, '');
}

let app;
const tokens = {};

before(async () => {
  app = await startApp();
  tokens.owner = app.token;
  for (const role of ROLE_KEYS.filter((key) => key !== 'owner')) {
    const email = `${role}@example.com`;
    const res = await app.call('POST', '/staff', { name: role, email, password: 'some-pass', role });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    tokens[role] = (await app.call('POST', '/auth/login', { identifier: email, password: 'some-pass' }, '')).body.access_token;
  }
});
after(() => app.close());

test('each role has exactly the permissions of the table', async () => {
  assert.deepEqual(Object.keys(PERMISSIONS).sort(), Object.keys(TABLE).sort());
  for (const [index, role] of ROLE_KEYS.entries()) {
    const expected = Object.keys(TABLE).filter((id) => TABLE[id][index] === 'Y').sort();
    const { body } = await app.call('GET', '/auth/me', undefined, tokens[role]);
    assert.deepEqual(body.user.permissions.sort(), expected, role);
  }
});

test('the list of routes above holds every route', () => {
  assert.deepEqual(listed.map(([, method, path]) => `${method} ${path}`).sort(), [...new Set(servedRoutes())].sort());
});

test('an assistant and an accountant get from every route what the table says', async () => {
  for (const role of ['assistant', 'accountant']) {
    for (const [permission, method, path] of listed.filter(([permission]) => permission !== 'public')) {
      const allowed = permission === 'signed-in' || (permission !== 'owner' && roleHasPermission(role, permission));
      const route = path.replace(':date', '2027-01-01').replace(':key', 'theme_mode').replace(/:\w+/g, '1');
      const res = await app.call(method, route, method === 'GET' ? undefined : {}, tokens[role]);
      const told = `${role} ${method} ${route}: ${res.status} ${JSON.stringify(res.body)}`;
      // 501 is a route that is not built yet.
      if (allowed) assert.ok(![401, 403].includes(res.status) && (res.status < 500 || res.status === 501), told);
      else assert.equal(res.status, 403, told);
    }
  }
});

test('an assistant marks only their own work, and an accountant reads no client or ticket', async () => {
  const get = (role, route) => app.call('GET', route, undefined, tokens[role]);
  for (const route of ['/appointments/x/lines/y/start', '/appointments/x/lines/y/done']) {
    assert.equal((await app.call('POST', route, {}, tokens.accountant)).status, 403, route);
    assert.equal((await app.call('POST', route, {}, tokens.assistant)).status, 404, route);
  }
  for (const route of ['/orders', '/customers', '/customers/search?q=ab', '/customers-search?q=ab', '/crm/lookup?phone=1', '/appointments', '/audit']) {
    assert.equal((await get('accountant', route)).status, 403, route);
  }
  assert.equal((await get('accountant', '/reports/summary')).status, 200);
  assert.equal((await get('assistant', '/orders')).status, 403);
});

test('each new route admits who may use it', async () => {
  const roles = (letters) => ROLE_KEYS.filter((_, index) => letters[index] === 'Y');
  const routes = [
    ['GET', '/refunds', 'refunds.view', 200], ['GET', '/refunds/refundable/1', 'refunds.view', 404], ['GET', '/refunds/1', 'refunds.view', 404],
    ['POST', '/refunds/1/print', 'refunds.view', 404], ['POST', '/refunds', 'bills.manage', 400],
    ['GET', '/cash/current', 'cash.day', 200], ['POST', '/cash/open', 'cash.day', 400], ['GET', '/cash/categories', 'cash.day', 200],
    ['GET', '/cash/days', 'cash.view', 200], ['GET', '/cash/days/1', 'cash.view', 404], ['POST', '/cash/days/1/print', 'cash.view', 404],
    ['POST', '/cash/1/reopen', 'cash.reopen', 400],
    ['GET', '/pay', 'pay.view-all', 200], ['GET', '/pay/x', 'pay.view-all', 404], ['GET', '/pay/mine', 'pay.own', 200],
    ['GET', '/pay/rules', 'pay.manage', 200], ['GET', '/pay/tips', 'tips.payout', 200], ['GET', '/pay/orders/1/staff', 'bills.manage', 200],
    ['GET', '/pay/bills/999/tips', 'bills.manage', 404], ['POST', '/pay/payouts', 'tips.payout', 400], ['PUT', '/discounts/limits', 'settings.manage', 400],
    ['GET', '/audit', 'audit.view', 200], ['GET', '/audit/export', 'audit.view', 200], ['GET', '/reports/register', 'reports.view', 200],
    ['GET', '/reports/prepaid', 'reports.view', 200],
    ['POST', '/bills/1/tip', 'bills.manage', 400], ['POST', '/bills/1/payments/1/correct', 'payments.correct', 400],
    ['POST', '/customers/x/points', 'payments.correct', 400],
  ];
  for (const [method, route, permission, admitted] of routes) {
    for (const role of ROLE_KEYS) {
      const res = await app.call(method, route, method === 'GET' ? undefined : {}, tokens[role]);
      assert.equal(res.status, roles(TABLE[permission]).includes(role) ? admitted : 403, `${role} ${method} ${route}`);
    }
  }
});

test('the routes for repeat visits check the permission, and who the client is', async () => {
  const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
  const sql = app.db.getDatabase();
  const idOf = (role) => sql.prepare('SELECT id FROM users WHERE role = ?').get(role).id;
  const client = async (name) => ok(await app.call('POST', '/customers', { name })).customer.id;
  const theirs = await client('Theirs');
  const other = await client('Other');
  // A ticket with the stylist on its line and the assistant as its stylist: both may see the client.
  const { order } = ok(await app.call('POST', '/orders', {
    customer_id: theirs, stylist_id: idOf('assistant'), items: [{ product_id: 'prod-1', performed_by_user_id: idOf('stylist') }],
  }));
  const at = '2027-01-01T00:00:00.000Z';
  const category = sql.prepare('SELECT id FROM categories LIMIT 1').get().id;
  for (const [id, customer] of [['mine', theirs], ['not-mine', other]]) {
    sql.prepare('INSERT INTO patch_tests (id, customer_id, category_id, tested_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, customer, category, at, at, at);
    sql.prepare(`INSERT INTO colour_formulas (id, customer_id, service_name, formula, business_date, created_at, updated_at)
      VALUES (?, ?, 'Colour', '6.3', '2027-01-01', ?, ?)`).run(id, customer, at, at);
  }

  const clientRoutes = (customer, record) => [
    ['GET', `/clients/${customer}/card`, 'customers.use'], ['GET', `/clients/${customer}/visits`, 'customers.use'],
    ['GET', `/clients/${customer}/alerts`, 'health.view'], ['PUT', `/clients/${customer}/health`, 'health.edit'],
    ['POST', `/clients/${customer}/health/withdraw`, 'health.edit'], ['POST', `/clients/${customer}/patch-tests`, 'health.edit'],
    ['PUT', `/clients/patch-tests/${record}`, 'health.edit'], ['GET', `/clients/${customer}/formulas`, 'appointments.use'],
    ['POST', `/clients/${customer}/formulas`, 'appointments.use'], ['PUT', `/clients/formulas/${record}`, 'appointments.use'],
  ];
  const line = `/orders/${order.id}/items/1/prepaid`;
  const routes = [
    ...clientRoutes(theirs, 'mine'), ['POST', '/clients/merge', 'clients.merge'],
    ...listed.filter(([, , path]) => path.startsWith('/prepaid'))
      .map(([permission, method, path]) => [method, path.replace(':id', 'x'), permission]),
    ['PUT', line, 'prepaid.use'], ['DELETE', line, 'prepaid.use'],
  ];
  const call = (method, route, role) => app.call(method, route, method === 'GET' ? undefined : {}, tokens[role]);
  for (const [index, role] of ROLE_KEYS.entries()) {
    for (const [method, route, permission] of routes) {
      const { status } = await call(method, route, role);
      const what = `${role} ${method} ${route}`;
      // The allowed ones refuse the empty request in their own way.
      if (TABLE[permission][index] !== 'Y') assert.equal(status, 403, what);
      else assert.ok(![401, 403, 500, 501].includes(status), `${what} ${status}`);
    }
  }
  for (const role of ['stylist', 'assistant']) {
    for (const [method, route, permission] of clientRoutes(other, 'not-mine')) {
      assert.equal((await call(method, route, role)).status, roleHasPermission(role, permission) ? 404 : 403, `${role} ${method} ${route}`);
    }
  }
});

test('prepaid settings are not written through the general settings', async () => {
  for (const key of ['tax_when_voucher', 'commission_prepaid', 'renewal_reminder_days']) {
    assert.equal((await app.call('PUT', `/settings/${key}`, { value: 'use' }, tokens.manager)).status, 400, key);
  }
});
