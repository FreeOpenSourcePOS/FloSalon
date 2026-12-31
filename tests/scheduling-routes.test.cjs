// The routes of docs/design/scheduler.md 6.2 that are not built yet answer 501, each behind its permission.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

const COUNTER = ['owner', 'manager', 'cashier'];
const MANAGERS = ['owner', 'manager'];
const EVERYONE = ['owner', 'manager', 'cashier', 'stylist'];

test('each stub admits only who may use it', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
  const tokens = { owner: app.token };
  const ids = {};
  for (const role of ['manager', 'cashier', 'stylist', 'other']) {
    const identifier = `${role}@example.com`;
    ids[role] = ok(await app.call('POST', '/staff', { name: role, email: identifier, password: 'some-pass', role: role === 'other' ? 'stylist' : role })).staff.id;
    tokens[role] = ok(await app.call('POST', '/auth/login', { identifier, password: 'some-pass' }, '')).access_token;
  }
  const book = async (staff_id, time) => ok(await app.call('POST', '/appointments',
    { customer_name: 'Tara', starts_at: `2027-03-01T${time}`, lines: [{ service_id: 'prod-1', staff_id }] })).appointment.id;
  const own = await book(ids.stylist, '10:00');
  const others = await book(ids.other, '10:00');
  const lineOf = (visit) => app.db.getDatabase().prepare('SELECT id FROM appointment_services WHERE appointment_id = ?').get(visit).id;
  const [ownLine, otherLine] = [lineOf(own), lineOf(others)];

  const routes = [
    ['POST', '/appointments/walk-in', COUNTER],
    ['POST', `/appointments/${own}/lines/${ownLine}/start`, EVERYONE],
    ['POST', `/appointments/${own}/lines/${ownLine}/done`, EVERYONE],
    ['POST', `/appointments/${own}/lines/${ownLine}/undo`, COUNTER],
    ['POST', `/appointments/${own}/lines`, COUNTER],
    ['DELETE', `/appointments/${own}/lines/${ownLine}`, COUNTER],
    ['POST', `/appointments/${own}/products`, COUNTER],
    ['GET', '/board', COUNTER],
    ['POST', `/print/service-slip/${own}`, EVERYONE],
  ];
  const send = (method, route, token) => app.call(method, route, method === 'GET' ? undefined : {}, token);
  for (const [method, route, allowed] of routes) {
    assert.equal((await send(method, route, '')).status, 401, `${method} ${route}`);
    for (const role of EVERYONE) {
      const res = await send(method, route, tokens[role]);
      assert.equal(res.status, allowed.includes(role) ? 501 : 403, `${role} ${method} ${route}`);
      if (res.status === 501) assert.ok(res.body.error);
    }
  }
  // Someone else's work does not exist for a stylist.
  for (const route of [`/appointments/${others}/lines/${otherLine}/start`, `/appointments/${others}/lines/${otherLine}/done`,
    `/appointments/${own}/lines/${otherLine}/start`, `/print/service-slip/${others}`]) {
    assert.equal((await send('POST', route, tokens.stylist)).status, 404, route);
  }
});
