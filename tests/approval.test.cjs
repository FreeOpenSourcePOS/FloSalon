// Who may do what alone, and approving with a staff PIN.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app, approve, ids = {};
const sql = () => app.db.getDatabase();
const refused = (user, need, approval) => {
  try {
    approve(user, need, approval);
  } catch (error) {
    return { status: error.status, ...error.details };
  }
  assert.fail('was not refused');
};
const logged = () => sql().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'approval.wrong_pin'").get().n;

before(async () => {
  app = await startApp();
  ({ approve } = require('../dist/main/services/approval'));
  ids.owner = sql().prepare('SELECT id FROM users').get().id;
  const people = [['manager', 'manager', '1111'], ['nopin', 'manager', ''], ['cashier', 'cashier', '2222'], ['stylist', 'stylist', '']];
  for (const [name, role, pin] of people) {
    const res = await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: 'some-pass', role, pin });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    ids[name] = res.body.staff.id;
  }
});
after(() => app.close());

test('each role discounts up to its limit on its own, and the owner can change them', () => {
  for (const [role, percent] of [['owner', 100], ['manager', 100], ['cashier', 10], ['stylist', 0]]) {
    assert.equal(approve(ids[role], { percent }), null, role);
  }
  assert.equal(refused(ids.stylist, { percent: 1 }).code, 'approval_needed');
  app.db.upsertSettings({ discount_limits: JSON.stringify({ cashier: 25, manager: 50 }) });
  assert.equal(approve(ids.cashier, { percent: 25 }), null);
  assert.equal(refused(ids.manager, { percent: 60 }).limit, 50);
  app.db.upsertSettings({ discount_limits: '' });
});

test('over the limit, it names who can approve', () => {
  const answer = refused(ids.cashier, { percent: 40 });
  assert.deepEqual([answer.status, answer.code, answer.percent, answer.limit], [403, 'approval_needed', 40, 10]);
  assert.deepEqual(answer.approvers.map((a) => [a.name, a.has_pin]), [['Asha', false], ['manager', true], ['nopin', false]]);
  assert.equal(approve(ids.cashier, { percent: 40 }, { approver_id: ids.manager, pin: '1111' }), ids.manager);
  // Someone without a PIN, or whose own role does not cover it, cannot approve.
  for (const approver_id of [ids.nopin, ids.cashier]) {
    assert.equal(refused(ids.cashier, { percent: 40 }, { approver_id, pin: '2222' }).code, 'approval_needed');
  }
});

test('a permission is approved the same way', () => {
  assert.equal(approve(ids.manager, { permission: 'refunds.create' }), null);
  assert.equal(refused(ids.cashier, { permission: 'refunds.create' }).code, 'approval_needed');
  assert.equal(approve(ids.cashier, { permission: 'refunds.create' }, { approver_id: ids.manager, pin: '1111' }), ids.manager);
});

test('five wrong PINs block that approver for 15 minutes, and each is logged even when the change is rolled back', async (t) => {
  const attempt = (pin) => sql().transaction(() => approve(ids.cashier, { percent: 40 }, { approver_id: ids.manager, pin }))();
  const code = (pin) => { try { attempt(pin); return 'ok'; } catch (error) { return error.details.code; } };
  const start = Date.now();
  t.mock.method(Date, 'now', () => start);
  for (let i = 0; i < 4; i++) assert.equal(code('0000'), 'wrong_pin');
  assert.equal(code('0000'), 'pin_blocked');
  assert.equal(code('1111'), 'pin_blocked');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(logged(), 5);
  Date.now.mock.mockImplementation(() => start + 15 * 60_000 - 1);
  assert.equal(code('1111'), 'pin_blocked');
  Date.now.mock.mockImplementation(() => start + 15 * 60_000 + 1);
  assert.equal(code('1111'), 'ok');
});
