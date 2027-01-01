// Patch tests: each state, judged for the asked date, and a start that is refused and then allowed.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app, asMina, asCashier, mina, boss, category, tara;
const HOUR = 3_600_000;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString();
const client = async (name, extra = {}) => ok(await app.call('POST', '/customers', { name, ...extra })).customer.id;
const consent = async (id) => ok(await app.call('PUT', `/clients/${id}/health`, { consent: true, allergies: '', health_notes: '' }));
const record = async (id, result, tested_at = ago(72)) =>
  ok(await app.call('POST', `/clients/${id}/patch-tests`, { category_id: category, tested_at, result })).patch_test;
const states = async (id, date) => ok(await app.call('GET', `/clients/${id}/alerts?service_ids=prod-1${date ? `&date=${date}` : ''}`))
  .patch_tests.map((warning) => warning.state);

let requests = 0;
const walkIn = async (body, service = 'prod-1') => ok(await app.call('POST', '/appointments/walk-in', {
  client_request_id: `patch-${++requests}`, lines: [{ service_id: service, staff_id: mina }], ...body,
})).appointment;
const start = (visit, patch_test, as) => app.call('POST', `/appointments/${visit.id}/lines/${visit.lines[0].id}/start`,
  { book_anyway: true, patch_test }, as);

before(async () => {
  app = await startApp();
  for (let day = 0; day < 7; day++) {
    sql('INSERT OR REPLACE INTO opening_hours (weekday, opens, closes, closed) VALUES (?, ?, ?, 0)').run(day, '00:00', '00:00');
  }
  const add = async (name, role) => {
    const { staff } = ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role }));
    return [staff.id, ok(await app.call('POST', '/auth/login', { email: `${name}@example.com`, password: `${name}-pass` }, '')).access_token];
  };
  [mina, asMina] = await add('mina', 'stylist');
  [, asCashier] = await add('cash', 'cashier');
  boss = ok(await app.call('POST', '/staff', { name: 'boss', email: 'boss@example.com', password: 'boss-pass', role: 'manager', pin: '4821' })).staff.id;
  category = sql("SELECT category_id AS id FROM products WHERE id = 'prod-1'").get().id;
  ok(await app.call('PUT', `/categories/${category}`, { patch_test_valid_days: 180 }));
  tara = await client('Tara', { phone: '98765 11111' });
});
after(() => app.close());

test('the category says whether a test is needed', async () => {
  for (const bad of [{ patch_test_valid_days: 0 }, { patch_test_valid_days: 1.5 }, { patch_test_wait_hours: -1 }]) {
    assert.equal((await app.call('PUT', `/categories/${category}`, bad)).status, 400, JSON.stringify(bad));
  }
  const { category: saved } = ok(await app.call('PUT', `/categories/${category}`, { name: 'Colour' }));
  assert.deepEqual([saved.patch_test_valid_days, saved.patch_test_wait_hours], [180, null]);
  const { category: none } = ok(await app.call('POST', '/categories', { name: 'Nails' }));
  assert.equal(none.patch_test_valid_days, null);
});

test('a record needs consent', async () => {
  const refused = await app.call('POST', `/clients/${tara}/patch-tests`, { category_id: category, tested_at: ago(1) });
  assert.deepEqual([refused.status, refused.body.code], [409, 'consent_needed']);
  await consent(tara);
  for (const bad of [{ tested_at: ago(-2) }, { tested_at: 'soon' }, { category_id: 'nothing' }, { result: 'fine' }]) {
    const res = await app.call('POST', `/clients/${tara}/patch-tests`, { category_id: category, tested_at: ago(1), ...bad });
    assert.equal(res.status, 400, JSON.stringify(bad));
  }
});

test('the newest record decides, for the date asked about', async () => {
  assert.deepEqual(await states(tara), ['none']);
  const first = await record(tara, 'pending', ago(100));
  assert.deepEqual(await states(tara), ['pending']);
  ok(await app.call('PUT', `/clients/patch-tests/${first.id}`, { result: 'passed' }));
  assert.deepEqual(await states(tara), []);
  assert.deepEqual(await states(tara, '2099-01-01'), ['expired']);
  assert.deepEqual(await states(tara, first.valid_until), []);

  await record(tara, 'passed', ago(1));
  assert.deepEqual(await states(tara), ['too_soon']);
  ok(await app.call('PUT', `/categories/${category}`, { patch_test_wait_hours: 0 }));
  assert.deepEqual(await states(tara), []);
  ok(await app.call('PUT', `/categories/${category}`, { patch_test_wait_hours: null }));

  await record(tara, 'reaction', ago(0));
  assert.deepEqual([await states(tara), await states(tara, '2099-01-01')], [['reaction'], ['reaction']]);
  const card = ok(await app.call('GET', `/clients/${tara}/card`));
  assert.deepEqual(card.patch_status.map((row) => row.state), ['reaction']);
  assert.equal((await app.call('GET', `/clients/${tara}/alerts?date=1-2-3`)).status, 400);
});

test('after a reaction only a manager or owner lets the service start', async () => {
  const visit = await walkIn({ customer_id: tara });
  const refused = await start(visit);
  assert.deepEqual([refused.status, refused.body.code, refused.body.no_client, refused.body.warnings[0].state],
    [409, 'patch_test', false, 'reaction']);
  const needs = await start(visit, { reason: 'Client insists' }, asMina);
  assert.deepEqual([needs.status, needs.body.code], [403, 'approval_needed']);
  ok(await start(visit, { reason: 'Client insists', approval: { approver_id: boss, pin: '4821' } }, asMina));
  const log = sql("SELECT entity_id, reason, approved_by, after FROM audit_log WHERE action = 'patch_test.skipped'").all();
  assert.deepEqual(log.map((row) => [row.entity_id, row.reason, row.approved_by]), [[visit.id, 'Client insists', boss]]);
  const { entries } = ok(await app.call('GET', '/audit?action=patch_test.skipped'));
  assert.equal(entries[0].subject, 'Tara');
});

test('without a passed test a reason is enough, and with one nothing is asked', async () => {
  const noor = await client('Noor');
  const visit = await walkIn({ customer_id: noor });
  const refused = await start(visit, undefined, asCashier);
  assert.deepEqual([refused.status, refused.body.warnings[0].state], [409, 'none']);
  assert.equal(sql('SELECT status FROM appointment_services WHERE appointment_id = ?').get(visit.id).status, 'pending');
  ok(await start(visit, { reason: 'Tested elsewhere' }, asCashier));

  const uma = await client('Uma');
  await consent(uma);
  await record(uma, 'passed');
  ok(await start(await walkIn({ customer_id: uma })));
});

test('a walk-in without a card is asked too, and a phone number finds the card', async () => {
  const nobody = await walkIn({ customer_name: 'Passer by' });
  const refused = await start(nobody);
  assert.deepEqual([refused.status, refused.body.no_client, refused.body.warnings], [409, true, []]);
  ok(await start(nobody, { reason: 'Patch done today' }));

  const byPhone = await walkIn({ customer_name: 'T', customer_phone: '98765 11111' });
  assert.equal((await start(byPhone)).body.warnings[0].state, 'reaction');
});

test('every role gets the same warning with the visit, for its date and their own lines', async () => {
  const { staff } = ok(await app.call('POST', '/staff', { name: 'ravi', email: 'ravi@example.com', password: 'ravi-pass', role: 'stylist' }));
  sql("INSERT INTO products (id, name, price, kind) VALUES ('trim', 'Trim', 100, 'service')").run();
  const lea = await client('Lea');
  await consent(lea);
  await record(lea, 'passed');
  const book = async (starts_at, lines) => ok(await app.call('POST', '/appointments', {
    customer_id: lea, starts_at, lines, book_anyway: true,
  })).appointment;
  const own = await book('2099-03-02T10:00', [{ service_id: 'prod-1', staff_id: mina }]);
  const shared = await book('2099-03-03T10:00', [{ service_id: 'trim', staff_id: mina }, { service_id: 'prod-1', staff_id: staff.id }]);
  const seen = async (visit, as) => ok(await app.call('GET', `/appointments?start_date=${visit.business_date}`, undefined, as))
    .appointments.find((row) => row.id === visit.id);
  const statesOf = (row) => row.patch_warnings.map((warning) => warning.state);

  const full = await seen(own);
  const stylist = await seen(own, asMina);
  assert.deepEqual(statesOf(full), ['expired']);
  assert.deepEqual(stylist.patch_warnings, full.patch_warnings);
  assert.equal('customer_id' in stylist, false);
  assert.deepEqual([statesOf(await seen(shared)), statesOf(await seen(shared, asMina))], [['expired'], []]);

  // Judged for today, the test holds; a client without one is warned until the service has started.
  assert.deepEqual((await walkIn({ customer_id: lea })).patch_warnings, []);
  const noa = await walkIn({ customer_id: await client('Noa') });
  assert.deepEqual(statesOf(noa), ['none']);
  assert.deepEqual(statesOf(ok(await app.call('GET', '/board')).waiting.find((row) => row.id === noa.id)), ['none']);
  ok(await start(noa, { reason: 'Tested elsewhere' }));
  assert.deepEqual(statesOf(await seen(noa)), []);
});

test('a service without a category starts, and deleting what records refer to works', async () => {
  sql("INSERT INTO products (id, name, price, kind) VALUES ('loose', 'Loose', 100, 'service')").run();
  ok(await start(await walkIn({ customer_id: tara }, 'loose')));
  ok(await app.call('POST', `/clients/${tara}/formulas`, { service_name: 'Colour', formula: '6', category_id: category, staff_id: mina }));
  const staff = await app.call('DELETE', `/staff/${mina}`);
  assert.deepEqual([staff.status, staff.body.code], [409, 'history']);
  const { category: plain } = ok(await app.call('POST', '/categories', { name: 'Cuts' }));
  ok(await app.call('DELETE', `/categories/${category}?move_to=${plain.id}`));
  assert.deepEqual(await states(tara), []);
  assert.deepEqual(ok(await app.call('GET', `/clients/${tara}/card`)).patch_status, []);
});
