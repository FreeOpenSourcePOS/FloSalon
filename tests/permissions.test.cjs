// The table of docs/design/money.md 8, and that the new roles can change nothing they should not.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');
const { PERMISSIONS, ROLE_KEYS } = require('../dist/shared/permissions');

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
};

// Every route that changes something. Signing in and out, one's own password, printing and support tickets are
// for everyone with the permission of the table, and are not listed.
const WRITES = `
  POST /categories | PUT /categories/x | DELETE /categories/x
  POST /products | PUT /products/x | DELETE /products/x | POST /products/x/stock
  POST /addon-groups | PUT /addon-groups/x | DELETE /addon-groups/x | POST /addon-groups/x/addons
  PUT /addon-groups/x/addons/y | DELETE /addon-groups/x/addons/y
  POST /orders | POST /orders/1/items | PATCH /orders/1/status | POST /orders/1/items/1/price
  PATCH /orders/1/items/1/cancel | PATCH /orders/1/items/1/restore | PATCH /order-items/1/status
  POST /appointments | PUT /appointments/x | POST /appointments/x/checkout | POST /appointments/check
  POST /appointments/walk-in | POST /appointments/x/lines/y/undo | POST /appointments/x/lines
  DELETE /appointments/x/lines/y | POST /appointments/x/products
  PUT /schedule/hours | PUT /schedule/staff/x/week | PUT /schedule/staff/x/days/2027-01-01 | DELETE /schedule/staff/x/days/2027-01-01
  POST /schedule/blocks | PUT /schedule/blocks/x | DELETE /schedule/blocks/x
  POST /schedule/resources | PUT /schedule/resources/x | DELETE /schedule/resources/x
  POST /bills/generate | POST /bills/1/payment | POST /bills/1/tip | POST /bills/1/payments/1/correct | POST /bills/1/applyDiscount
  POST /customers | PUT /customers/x | DELETE /customers/x | DELETE /customers/admin/cleanup
  POST /customers/x/points | POST /customers/x/points/check
  PUT /discounts/limits | POST /refunds
  POST /cash/open | POST /cash/movements | POST /cash/movements/1/void | POST /cash/categories | PUT /cash/categories/1
  POST /cash/1/close | POST /cash/1/reopen
  PUT /pay/rules | PUT /pay/items/1/staff | POST /pay/adjustments | POST /pay/payouts | POST /pay/payouts/1/cancel
  POST /staff | PUT /staff/x | DELETE /staff/x | PUT /staff/x/signin | DELETE /staff/x/signin
  POST /staff/x/leave-salon | POST /staff/x/return | PUT /staff/x/services
  PUT /settings/business | PUT /settings/tax | PUT /settings/loyalty | PUT /settings/offline-mode | PUT /settings/network-access
  PUT /settings/theme_mode
  POST /printers | PUT /printers/x | DELETE /printers/x | POST /printers/x/set-default | POST /printers/x/test | POST /printers/x/open-drawer
  PUT /connect/enabled | PUT /connect/server | POST /connect/pairing | POST /connect/pairing/decision
  DELETE /connect/devices/x | DELETE /connect/devices
  POST /support-ticket/retry
  POST /tax-packs/activate | POST /tax-packs/deactivate | PUT /tax-packs/manual | POST /tax-packs/check-updates
  POST /db/import
`.split(/[|\n]/).map((entry) => entry.trim()).filter(Boolean).map((entry) => entry.split(' '));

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

test('an accountant and an assistant are refused every write', async () => {
  for (const role of ['accountant', 'assistant']) {
    for (const [method, route] of WRITES) {
      // The table gives an assistant `customers.use`, so they may add a client.
      if (role === 'assistant' && `${method} ${route}` === 'POST /customers') continue;
      const res = await app.call(method, route, {}, tokens[role]);
      assert.equal(res.status, 403, `${role} ${method} ${route}: ${JSON.stringify(res.body)}`);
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
    ['GET', '/pay/bills/999/tips', 'bills.manage', 404], ['POST', '/pay/payouts', 'tips.payout', 400],['PUT', '/discounts/limits', 'settings.manage', 400],
    ['GET', '/audit', 'audit.view'], ['GET', '/audit/export', 'audit.view'], ['GET', '/reports/register', 'reports.view', 200],
    ['POST', '/bills/1/tip', 'bills.manage', 400], ['POST', '/bills/1/payments/1/correct', 'payments.correct', 400],
    ['POST', '/customers/x/points', 'payments.correct', 400],
  ];
  // Stubs answer 501; a built route refuses the empty body.
  for (const [method, route, permission, admitted = 501] of routes) {
    for (const role of ROLE_KEYS) {
      const res = await app.call(method, route, method === 'GET' ? undefined : {}, tokens[role]);
      assert.equal(res.status, roles(TABLE[permission]).includes(role) ? admitted : 403, `${role} ${method} ${route}`);
    }
  }
});
