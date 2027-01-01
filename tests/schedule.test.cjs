// Working time setup: docs/design/scheduler.md 3.2 to 3.4 and work package 4.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const bad = (res, status = 400) => assert.equal(res.status, status, JSON.stringify(res.body));

async function setup(t, timezone) {
  const app = await startApp();
  t.after(() => app.close());
  if (timezone) app.db.upsertSettings({ timezone });
  const add = async (name, role = 'stylist') => {
    const email = `${name.toLowerCase()}@example.com`;
    const id = ok(await app.call('POST', '/staff', { name, email, password: 'some-pass', role })).staff.id;
    const token = ok(await app.call('POST', '/auth/login', { identifier: email, password: 'some-pass' }, '')).access_token;
    return { id, token };
  };
  const book = async (staff_id, starts_at) => ok(await app.call('POST', '/appointments',
    { customer_name: 'Tara', starts_at, lines: [{ service_id: 'prod-1', staff_id }] })).appointment;
  const schedule = async (from, to = from, token) => ok(await app.call('GET', `/schedule?from=${from}&to=${to}`, undefined, token));
  return { app, add, book, schedule };
}

test('a salon that sets up nothing is open 09:00 to 21:00', async (t) => {
  const { schedule } = await setup(t);
  const found = await schedule('2027-03-01', '2027-03-07');
  assert.equal(found.opening_hours.length, 7);
  assert.ok(found.opening_hours.every((day) => day.opens === '09:00' && day.closes === '21:00' && !day.closed));
  assert.deepEqual([found.shift_patterns, found.shift_changes, found.blocks, found.resources], [[], [], [], []]);
});

test('hours and shifts are checked, overnight ones included', async (t) => {
  const { app, add, schedule } = await setup(t);
  const { id } = await add('Meera');
  const hours = (row) => app.call('PUT', '/schedule/hours', { hours: [{ weekday: 1, closed: false, ...row }] });
  bad(await hours({ opens: '9:00', closes: '21:00' }));
  bad(await hours({ opens: '10:00', closes: '10:00' }));
  assert.equal(ok(await hours({ opens: '18:00', closes: '02:00' })).opening_hours[1].closes, '02:00');

  const week = (...days) => app.call('PUT', `/schedule/staff/${id}/week`, { days });
  const night = { weekday: 1, starts: '18:00', ends: '02:00' };
  bad(await week({ ...night, breaks: [{ starts: '03:00', ends: '03:30' }] }));
  bad(await week({ ...night, breaks: [{ starts: '23:30', ends: '00:30' }, { starts: '00:00', ends: '01:00' }] }));
  bad(await week(night, { weekday: 2, starts: '01:00', ends: '09:00' }));
  bad(await week(night, night));
  const saved = ok(await week({ ...night, breaks: [{ starts: '23:30', ends: '00:30' }] }));
  assert.equal(saved.shift_patterns.length, 1);
  assert.equal((await schedule('2027-03-01')).shift_patterns[0].breaks[0].ends, '00:30');
  assert.deepEqual(ok(await week()).shift_patterns, []);
  bad(await app.call('PUT', '/schedule/staff/nobody/week', { days: [] }), 404);
});

test('daylight saving days: skipped times are refused and whole days are 23 or 25 hours', async (t) => {
  const { app, add } = await setup(t, 'Europe/Madrid');
  const { id } = await add('Meera');
  const block = (body) => app.call('POST', '/schedule/blocks', { kind: 'leave', staff_id: id, ...body });
  const length = (saved) => (Date.parse(saved.ends_at) - Date.parse(saved.starts_at)) / 3_600_000;
  // Clocks go forward on 2027-03-28 and back on 2027-10-31.
  bad(await block({ date: '2027-03-28', start_time: '02:30', end_time: '04:00' }));
  const spring = ok(await block({ date: '2027-03-28' })).block;
  assert.equal(length(spring), 23);
  assert.deepEqual([spring.first_date, spring.last_date, spring.whole_day], ['2027-03-28', '2027-03-28', true]);
  assert.equal(length(ok(await block({ date: '2027-10-31' })).block), 25);
});

test('leave, closed days and shift changes list the affected visits and move nothing', async (t) => {
  const { app, add, book } = await setup(t);
  const { id } = await add('Meera');
  const other = await add('Ravi');
  const visit = await book(id, '2027-03-01T10:00');
  await book(other.id, '2027-03-01T10:00');
  const unchanged = async () => {
    const after = ok(await app.call('GET', '/appointments?start_date=2027-03-01')).appointments.find((row) => row.id === visit.id);
    assert.deepEqual([after.starts_at, after.visit_status, after.lines[0].staff_id], [visit.starts_at, visit.visit_status, id]);
  };

  const leave = ok(await app.call('POST', '/schedule/blocks', { kind: 'leave', staff_id: id, date: '2027-03-01', reason: 'Fever' }));
  assert.equal(leave.affected.count, 1);
  assert.equal(leave.affected.visits[0].id, visit.id);
  assert.equal(leave.affected.visits[0].staff_name, 'Meera');
  await unchanged();
  bad(await app.call('POST', '/schedule/blocks', { kind: 'leave', staff_id: id, date: '2027-03-01' }));
  bad(await app.call('POST', '/schedule/blocks', { kind: 'leave', date: '2027-03-01' }));
  bad(await app.call('POST', '/schedule/blocks', { kind: 'leave', staff_id: id, date: '2027-03-02', end_date: '2027-03-01' }));
  ok(await app.call('DELETE', `/schedule/blocks/${leave.block.id}`));

  const closed = ok(await app.call('POST', '/schedule/blocks', { kind: 'closed', date: '2027-03-01', end_date: '2027-03-02' }));
  assert.equal(closed.affected.count, 2);
  ok(await app.call('DELETE', `/schedule/blocks/${closed.block.id}`));

  const off = ok(await app.call('PUT', `/schedule/staff/${id}/days/2027-03-01`, { off: true }));
  assert.equal(off.affected.count, 1);
  assert.equal(off.shift_change.off, true);
  assert.equal(ok(await app.call('DELETE', `/schedule/staff/${id}/days/2027-03-01`)).affected.count, 0);

  const later = ok(await app.call('PUT', `/schedule/staff/${id}/week`, { days: [{ weekday: 1, starts: '12:00', ends: '18:00' }] }));
  assert.equal(later.affected.count, 1);
  const hours = Array.from({ length: 7 }, (_, weekday) => ({ weekday, opens: '11:00', closes: '20:00', closed: false }));
  assert.equal(ok(await app.call('PUT', '/schedule/hours', { hours })).affected.count, 2);
  await unchanged();
});

test('a resource in use is switched off, capacity counts, and a stale edit is refused', async (t) => {
  const { app, add, book, schedule } = await setup(t);
  const first = await book((await add('Meera')).id, '2027-03-01T10:00');
  const second = await book((await add('Ravi')).id, '2027-03-01T10:00');
  const bed = { name: 'Bed', kind: 'chair', group_name: 'Facial room', capacity: 2 };
  bad(await app.call('POST', '/schedule/resources', { ...bed, capacity: 0 }));
  const { resource } = ok(await app.call('POST', '/schedule/resources', bed));
  const spare = ok(await app.call('POST', '/schedule/resources', { name: 'Steamer', kind: 'machine', capacity: 1 })).resource;
  assert.equal(spare.group_name, 'Steamer');
  const db = app.db.getDatabase();
  for (const visit of [first, second]) {
    db.prepare('UPDATE appointment_services SET resource_id = ? WHERE appointment_id = ?').run(resource.id, visit.id);
  }

  const edit = (version, changes) => app.call('PUT', `/schedule/resources/${resource.id}`, { ...bed, version, ...changes });
  assert.equal(ok(await edit(1, { name: 'Bed 1' })).affected.count, 0);
  const stale = await edit(1, { name: 'Bed 2' });
  bad(stale, 409);
  assert.equal(stale.body.code, 'stale');
  assert.equal(stale.body.current.name, 'Bed 1');
  assert.equal(ok(await edit(2, { capacity: 1 })).affected.count, 2);

  const removed = ok(await app.call('DELETE', `/schedule/resources/${resource.id}`));
  assert.equal(removed.switched_off, true);
  assert.equal(removed.affected.count, 2);
  assert.equal(ok(await app.call('DELETE', `/schedule/resources/${spare.id}`)).switched_off, false);
  const left = (await schedule('2027-03-01')).resources;
  assert.deepEqual(left.map((row) => [row.id, row.is_active]), [[resource.id, false]]);
});

test('a stylist sees only their own shifts and time off, and changes nothing', async (t) => {
  const { app, add, schedule } = await setup(t);
  const meera = await add('Meera');
  const ravi = await add('Ravi');
  const desk = await add('Desk', 'cashier');
  for (const person of [meera, ravi]) {
    ok(await app.call('PUT', `/schedule/staff/${person.id}/week`, { days: [{ weekday: 1, starts: '10:00', ends: '18:00' }] }));
    ok(await app.call('PUT', `/schedule/staff/${person.id}/days/2027-03-02`, { off: true }));
    ok(await app.call('POST', '/schedule/blocks', { kind: 'leave', staff_id: person.id, date: '2027-03-03', reason: 'Private' }));
  }
  ok(await app.call('POST', '/schedule/blocks', { kind: 'closed', date: '2027-03-04', reason: 'Painting' }));

  const own = await schedule('2027-03-01', '2027-03-07', meera.token);
  assert.deepEqual(own.shift_patterns.map((row) => row.staff_id), [meera.id]);
  assert.deepEqual(own.shift_changes.map((row) => row.staff_id), [meera.id]);
  assert.deepEqual(own.blocks.map((row) => [row.staff_id, row.reason]), [[meera.id, 'Private'], [null, null]]);
  assert.equal((await schedule('2027-03-01', '2027-03-07', desk.token)).blocks.length, 3);

  for (const token of [meera.token, desk.token]) {
    bad(await app.call('POST', '/schedule/blocks', { kind: 'closed', date: '2027-03-05' }, token), 403);
    bad(await app.call('PUT', '/schedule/hours', { hours: [] }, token), 403);
    bad(await app.call('DELETE', `/schedule/staff/${meera.id}/days/2027-03-02`, undefined, token), 403);
  }
});

test('service timing is checked and follows its room group', async (t) => {
  const { app } = await setup(t);
  const service = (body) => app.call('PUT', '/products/prod-1', body);
  bad(await service({ processing_minutes: -1 }));
  bad(await service({ cleanup_minutes: 2.5 }));
  bad(await service({ resource_group: 'Facial room' }));
  const { resource } = ok(await app.call('POST', '/schedule/resources', { name: 'Room 1', kind: 'room', group_name: 'Facial room', capacity: 1 }));
  const saved = ok(await service({ processing_minutes: 30, finishing_minutes: 15, cleanup_minutes: 5, resource_group: 'Facial room' })).product;
  assert.deepEqual([saved.processing_minutes, saved.finishing_minutes, saved.cleanup_minutes, saved.resource_group], [30, 15, 5, 'Facial room']);
  assert.equal(ok(await service({ name: 'Facial' })).product.processing_minutes, 30);
  const group = async () => ok(await app.call('GET', '/products/prod-1')).product.resource_group;
  ok(await app.call('PUT', `/schedule/resources/${resource.id}`, { ...resource, group_name: 'Treatment room' }));
  assert.equal(await group(), 'Treatment room');
  ok(await app.call('DELETE', `/schedule/resources/${resource.id}`));
  assert.equal(await group(), null);

  const added = ok(await app.call('POST', '/products', { name: 'Colour', price: 900, processing_minutes: 40 })).product;
  assert.deepEqual([added.processing_minutes, added.cleanup_minutes, added.resource_group], [40, 0, null]);
});
