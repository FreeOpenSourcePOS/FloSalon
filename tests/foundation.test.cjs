const test = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

test('setup, sessions, staff and settings', async (t) => {
  const app = await startApp({ setup: false });
  t.after(() => app.close());
  const { call } = app;

  assert.equal((await call('GET', '/orders')).status, 401);
  assert.equal((await call('GET', '/ORDERS')).status, 401);
  assert.equal((await call('GET', '/auth/me')).status, 401);
  assert.deepEqual((await call('GET', '/auth/setup/status')).body, { needsSetup: true });

  const owner = { name: 'Asha', email: 'owner@example.com', phone: '98765 43210', password: 'owner-pass', business_name: 'Glow', country: 'IN', recovery_pin: '482915', terms_accepted: true };
  assert.equal((await call('POST', '/auth/setup/initialize', { ...owner, country: 'XX' })).status, 400);
  const created = await call('POST', '/auth/setup/initialize', owner);
  assert.equal(created.status, 200);
  assert.equal(created.body.tenants[0].currency, 'INR');
  assert.equal(created.body.user.phone, '+919876543210');
  assert.equal((await call('POST', '/auth/setup/initialize', { ...owner, email: 'x@example.com' })).status, 409);

  for (const identifier of ['owner@example.com', '9876543210', '+91 98765 43210']) {
    assert.equal((await call('POST', '/auth/login', { identifier, password: 'owner-pass' })).status, 200, identifier);
  }
  assert.equal((await call('POST', '/auth/login', { identifier: '9876543210', password: 'nope' })).status, 401);
  const asOwner = created.body.access_token;

  const stylist = await call('POST', '/staff', { name: 'Ravi', phone: '9123456780', password: 'ravi-pass', role: 'stylist', pin: '4321' }, asOwner);
  assert.equal(stylist.status, 201);
  assert.equal(stylist.body.staff.phone, '+919123456780');
  assert.equal(stylist.body.staff.has_pin, true);
  assert.equal('pin' in stylist.body.staff, false);
  assert.equal((await call('POST', '/staff', { name: 'Dup', phone: '+919123456780', password: 'dup-pass', role: 'stylist' }, asOwner)).status, 400);
  assert.equal((await call('POST', '/staff', { name: 'Bad', phone: '12', password: 'bad-pass', role: 'stylist' }, asOwner)).status, 400);
  const manager = await call('POST', '/staff', { name: 'Mia', email: 'mia@example.com', password: 'mia-pass', role: 'manager' }, asOwner);
  const asManager = (await call('POST', '/auth/login', { email: 'mia@example.com', password: 'mia-pass' })).body.access_token;
  const asStylist = (await call('POST', '/auth/login', { identifier: '9123456780', password: 'ravi-pass' })).body.access_token;

  // Permissions
  assert.equal((await call('POST', '/staff', { name: 'O', email: 'o@example.com', password: 'o-pass', role: 'owner' }, asManager)).status, 403);
  assert.equal((await call('PUT', `/staff/${created.body.user.id}/signin`, { password: 'taken' }, asManager)).status, 403);
  assert.equal((await call('DELETE', `/staff/${created.body.user.id}/signin`, undefined, asOwner)).status, 400);
  assert.equal((await call('GET', '/reports/daily', undefined, asStylist)).status, 403);
  assert.equal((await call('GET', '/db/export', undefined, asManager)).status, 403);
  assert.equal((await call('PUT', '/settings/business', { business_name: 'X' }, asStylist)).status, 403);
  const seen = (await call('GET', '/staff', undefined, asStylist)).body.staff[0];
  assert.deepEqual(Object.keys(seen).sort(), ['category_ids', 'colour', 'does_services', 'id', 'is_active', 'job_title', 'name', 'role', 'services']);

  // A password reset by a manager ends the old session.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const { id, version } = stylist.body.staff;
  assert.equal((await call('PUT', `/staff/${id}/signin`, { password: 'new-pass', version }, asManager)).status, 200);
  assert.equal((await call('GET', '/orders', undefined, asStylist)).status, 401);
  assert.equal((await call('DELETE', `/staff/${manager.body.staff.id}`, undefined, asOwner)).status, 200);
  assert.equal((await call('GET', '/orders', undefined, asManager)).status, 401);

  // Settings never expose service secrets.
  const all = (await call('GET', '/settings', undefined, asOwner)).body.settings;
  assert.equal(Object.keys(all).some((k) => k === 'jwt_secret' || k.startsWith('cloud_')), false);
  for (const key of ['jwt_secret', 'cloud_api_key', 'connect_store_id']) {
    assert.equal((await call('GET', `/settings/${key}`, undefined, asOwner)).status, 404);
    assert.equal((await call('PUT', `/settings/${key}`, { value: 'x' }, asOwner)).status, 404);
  }
  const exported = (await call('GET', '/db/export', undefined, asOwner)).body;
  assert.equal(exported.data.settings.some((row) => row.key === 'jwt_secret'), false);

  // Changing country keeps a chosen currency only when it is valid.
  const japan = await call('PUT', '/settings/business', { country: 'JP', currency: 'JPY', timezone: 'Asia/Tokyo' }, asOwner);
  assert.equal(japan.body.currency, 'JPY');
  assert.equal((await call('GET', '/settings/regional', undefined, asOwner)).body.currencyFractionDigits, 0);
  assert.equal((await call('PUT', '/settings/business', { timezone: 'Mars/Base' }, asOwner)).status, 400);
});
