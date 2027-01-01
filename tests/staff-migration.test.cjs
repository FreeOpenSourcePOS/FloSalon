// A salon at schema 7 moves to 8: staff apart from sign-ins, and one line per service of a visit.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp } = require('./helpers/app.cjs');
const { toV7 } = require('./helpers/v7.cjs');
const { buildBillJob } = require('../dist/main/printers/thermal');

let app, asMina, mina, ravi, billId, snapshot, oldRows;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = () => app.db.getDatabase();
const reopen = () => { app.db.closeDatabase(); app.db.initDatabase(); };
const DAY = '2027-03-01';

async function state() {
  const get = async (route) => ok(await app.call('GET', route));
  const reports = {};
  for (const route of ['daily-stats', 'summary', 'sales', 'staff-performance', 'top-services']) reports[route] = await get(`/reports/${route}`);
  const printer = sql().prepare('SELECT * FROM printers LIMIT 1').get();
  return {
    // Version 7 stored no version numbers, and of a line only the service, its price and its time.
    appointments: (await get(`/appointments?start_date=${DAY}&end_date=2027-03-05`)).appointments
      .map(({ version: _version, lines, ...visit }) => ({
        // And one person per visit: the first line's.
        ...visit, staff: lines[0].staff_id, lines: lines.map((l) => [l.service_id, l.name, l.price, l.starts_at, l.duration, l.status]),
      })),
    // v9 gives every older ticket line its list price.
    orders: (await get('/orders')).orders.map(({ items, ...order }) => ({ ...order, items: items.map(({ list_price: _list, ...item }) => item) })),
    // Version 7 has no version numbers, and only the last change as the day someone left.
    staff: (await get('/staff')).staff.map(({ version: _version, left_on: _left, ...person }) => person),
    reports,
    receipt: (await buildBillJob(printer, { billId })).data.toString('base64'),
  };
}
const rows = (table) => sql().prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
const visitColumns = () => sql().prepare(`SELECT id, customer_id, customer_name, customer_phone, starts_at, duration_minutes, notes,
  order_id, created_by, created_at, updated_at FROM appointments ORDER BY id`).all();

before(async () => {
  app = await startApp({ country: 'US' });
  const add = async (name) => ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role: 'stylist' })).staff.id;
  mina = await add('mina');
  ravi = await add('ravi');
  asMina = ok(await app.call('POST', '/auth/login', { identifier: 'mina@example.com', password: 'mina-pass' }, '')).access_token;
  sql().prepare("INSERT INTO staff (id, name, does_services, created_at, updated_at) VALUES ('demo-staff-1', 'Demo Stylist Anu', 1, ?, ?)")
    .run('2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z');

  // As the migration finds it: with stylists, the owner is not one of them.
  sql().prepare("UPDATE staff SET does_services = 0 WHERE id = (SELECT id FROM users WHERE role = 'owner')").run();

  const book = async (time, { staff = mina, services = ['prod-1'], durations = [], ...body } = {}) =>
    ok(await app.call('POST', '/appointments', {
      customer_name: 'Tara', starts_at: `${DAY}T${time}`, book_anyway: true,
      lines: services.map((service_id, i) => ({ service_id, staff_id: staff, duration: durations[i] })), ...body,
    })).appointment;
  const status = async (id, value) => ok(await app.call('PATCH', `/appointments/${id}/status`, { status: value, version: 1 }));
  // Version 7 had no reason to cancel with, and a no-show can only be set after the start time.
  const was = async (time, value) => sql().prepare('UPDATE appointments SET status = ? WHERE id = ?').run(value, (await book(time)).id);

  await book('09:00', { services: ['prod-1', 'prod-5'], durations: [30, 90], notes: 'longer than its services' });
  await book('11:30', { services: ['prod-1', 'prod-5'], durations: [20, 0] });
  await status((await book('12:00')).id, 'arrived');
  await status((await book('13:00')).id, 'done');
  await was('14:00', 'cancelled');
  await was('15:00', 'no_show');
  await book('10:00', { staff: 'demo-staff-1' });
  const paid = await book('16:00', { staff: ravi, services: ['prod-6', 'prod-6'], customer_phone: '+12025550123' });
  const { order } = ok(await app.call('POST', `/appointments/${paid.id}/checkout`));
  const { bill } = ok(await app.call('POST', '/bills/generate', { order_id: order.id }));
  billId = bill.id;
  ok(await app.call('POST', `/bills/${billId}/payment`, { method: 'cash', amount: bill.total }));
  const open = await book('19:00', { staff: ravi });
  ok(await app.call('POST', `/appointments/${open.id}/checkout`));
  ok(await app.call('POST', `/staff/${ravi}/leave-salon`, { version: 1 }));

  snapshot = await state();
  oldRows = visitColumns();
});
after(() => app.close());

test('a failed migration leaves the version 7 data as it was', () => {
  toV7(sql());
  // In the way of an index that is made after the appointments were converted.
  sql().exec('CREATE TABLE visit_events (x)');
  const dump = () => ['users', 'appointments', 'appointment_services', 'products', 'orders'].map(rows);
  const old = dump();
  assert.throws(reopen, /appointment_id/);
  app.db.closeDatabase();

  const Database = require('better-sqlite3');
  const file = new Database(app.db.getDbPath());
  assert.equal(file.prepare("SELECT value FROM settings WHERE key = 'schema_version'").get().value, '7');
  assert.deepEqual(['users', 'appointments', 'appointment_services', 'products', 'orders']
    .map((table) => file.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()), old);
  assert.equal(file.prepare("SELECT 1 FROM sqlite_master WHERE name = 'staff'").get(), undefined);
  file.exec('DROP TABLE visit_events');
  file.close();
  app.db.initDatabase();
});

test('the same lists, reports and receipt after the migration', async () => {
  assert.equal(app.db.getSettingValue('schema_version'), String(app.db.SCHEMA_VERSION));
  assert.deepEqual(await state(), snapshot);
  assert.deepEqual(visitColumns(), oldRows);
  assert.deepEqual(sql().pragma('foreign_key_check'), []);
});

test('everyone becomes staff, and the demo staff lose their sign-in', () => {
  const staff = Object.fromEntries(rows('staff').map((row) => [row.id, row]));
  assert.equal(Object.keys(staff).length, 4);
  assert.deepEqual([staff[mina].does_services, staff[ravi].does_services, staff['demo-staff-1'].does_services], [1, 1, 1]);
  assert.equal(staff[mina].left_on, null);
  assert.match(staff[ravi].left_on, /^\d{4}-\d{2}-\d{2}$/);
  const owner = sql().prepare("SELECT id FROM users WHERE role = 'owner'").get().id;
  assert.equal(staff[owner].does_services, 0);
  assert.deepEqual(rows('users').map((row) => row.id).sort(), [owner, mina, ravi].sort());
});

test('a visit has one line per service, filling its time', () => {
  const visit = (time) => sql().prepare('SELECT * FROM appointments WHERE starts_at = ?').get(new Date(`${DAY}T${time}:00-05:00`).toISOString());
  const lines = (time) => sql().prepare('SELECT * FROM appointment_services WHERE appointment_id = ? ORDER BY sort_order').all(visit(time).id);
  assert.deepEqual(lines('09:00').map((l) => [l.starts_at.slice(11, 16), l.duration, l.service_minutes, l.staff_id]),
    [['14:00', 30, 30, mina], ['14:30', 90, 45, mina]]);
  assert.deepEqual(lines('11:30').map((l) => l.duration), [20, 0]);
  assert.equal(visit('09:00').business_date, DAY);
  assert.deepEqual([visit('12:00').status, visit('13:00').status, lines('13:00')[0].status], ['arrived', 'done', 'done']);
  assert.ok(visit('12:00').arrived_at);
  const items = sql().prepare('SELECT id FROM order_items WHERE order_id = ? ORDER BY id').all(visit('16:00').order_id);
  assert.deepEqual(lines('16:00').map((l) => l.order_item_id), items.map((item) => item.id));
});

test('limits to one\'s own work follow the lines', async () => {
  const lines = ['prod-1', 'prod-5'].map((service_id) => ({ service_id, staff_id: 'demo-staff-1' }));
  const visit = ok(await app.call('POST', '/appointments', { customer_name: 'Uma', starts_at: '2027-03-02T10:00', lines })).appointment;
  const { customer } = ok(await app.call('POST', '/customers', { name: 'Uma', phone: '+12025550188' }));
  ok(await app.call('PUT', `/appointments/${visit.id}`, { version: 1, customer_id: customer.id }));
  const own = async () => ok(await app.call('GET', '/appointments?start_date=2027-03-02', undefined, asMina)).appointments.map((a) => a.id);
  const status = () => app.call('PATCH', `/appointments/${visit.id}/status`, { status: 'arrived', version: 2 }, asMina);
  // The old column says nothing any more.
  sql().prepare('UPDATE appointments SET staff_id = ? WHERE id = ?').run(mina, visit.id);
  assert.deepEqual(await own(), []);
  assert.equal((await status()).status, 404);
  assert.equal((await app.call('GET', `/customers/${customer.id}`, undefined, asMina)).status, 404);

  sql().prepare('UPDATE appointment_services SET staff_id = ? WHERE appointment_id = ? AND sort_order = 1').run(mina, visit.id);
  assert.deepEqual(await own(), [visit.id]);
  assert.equal((await status()).status, 200);
  assert.equal((await app.call('GET', `/customers/${customer.id}`, undefined, asMina)).status, 200);
});

test('a version 7 backup is restored and migrated', async () => {
  const file = path.join(path.dirname(app.db.getDbPath()), 'v7.db');
  const before = await state();
  toV7(sql());
  await app.db.createBackup(file);
  reopen();
  sql().exec('DELETE FROM appointment_services; DELETE FROM appointments;');
  const result = app.db.restoreBackup(file);
  assert.equal(result.success, true, result.error);
  assert.equal(result.backupSchemaVersion, 7);
  assert.deepEqual(await state(), before);
  fs.rmSync(file);
});

test('an export from version 7 is imported and converted', async () => {
  const before = await state();
  toV7(sql());
  const data = Object.fromEntries(sql().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all().map(({ name }) => [name, rows(name)]));
  reopen();
  ok(await app.call('POST', '/appointments',
    { customer_name: 'Later', starts_at: '2027-03-03T10:00', lines: [{ service_id: 'prod-1', staff_id: mina }] }));
  ok(await app.call('POST', '/db/import', { data: { schema_version: '7', data }, overwrite: true }));
  assert.deepEqual(await state(), before);
  assert.deepEqual(sql().pragma('foreign_key_check'), []);
});

test('an export carries staff and working time there and back', async () => {
  const at = '2027-01-01T00:00:00.000Z';
  sql().exec(`
    INSERT INTO staff (id, name, created_at, updated_at) VALUES ('s-new', 'No sign-in', '${at}', '${at}');
    INSERT INTO staff_services (staff_id, product_id, price) VALUES ('s-new', 'prod-1', 12.5);
    INSERT INTO resources (id, name, kind) VALUES ('r1', 'Room 1', 'room');
    INSERT INTO opening_hours (weekday, closed) VALUES (0, 1);
    INSERT INTO shift_patterns (staff_id, weekday, starts, ends) VALUES ('s-new', 1, '09:00', '17:00');
    INSERT INTO shift_changes (staff_id, date, off) VALUES ('s-new', '2027-03-01', 1);
    INSERT INTO time_blocks (id, kind, staff_id, resource_id, starts_at, ends_at) VALUES ('t1', 'blocked', 's-new', 'r1', '${at}', '${at}');
    INSERT INTO appointment_groups (id) VALUES ('g1');
    UPDATE appointments SET group_id = 'g1';
    INSERT INTO visit_events (id, appointment_id, at, type) SELECT 'e1', id, '${at}', 'create' FROM appointments LIMIT 1;
    INSERT INTO display_tokens (id, name, hash, created_at) VALUES ('d1', 'TV', 'secret', '${at}');
  `);
  const tables = ['staff', 'staff_services', 'resources', 'opening_hours', 'shift_patterns', 'shift_changes', 'time_blocks',
    'appointment_groups', 'appointments', 'appointment_services', 'visit_events'];
  const sorted = () => tables.map((table) => rows(table).map((row) => JSON.stringify(row)).sort());
  const before = sorted();
  const data = ok(await app.call('GET', '/db/export'));
  assert.equal(data.data.display_tokens, undefined);
  // Parents last, as a file might list them.
  data.data = Object.fromEntries(Object.entries(data.data).reverse());
  sql().exec("DELETE FROM visit_events; DELETE FROM shift_changes; UPDATE staff SET name = 'Changed';");
  ok(await app.call('POST', '/db/import', { data, overwrite: true }));
  assert.deepEqual(sorted(), before);
  assert.deepEqual(sql().pragma('foreign_key_check'), []);
});

test('staff rows missing for a user are added at the next start', () => {
  sql().prepare("INSERT INTO users (id, name, password, role) VALUES ('late', 'Late', '', 'cashier')").run();
  reopen();
  assert.equal(sql().prepare("SELECT does_services FROM staff WHERE id = 'late'").get().does_services, 0);
});

test('an owner without stylists does the services', () => {
  sql().prepare("UPDATE users SET is_active = 0 WHERE role = 'stylist'").run();
  sql().exec('DELETE FROM appointment_services; PRAGMA foreign_keys = OFF; DELETE FROM staff; PRAGMA foreign_keys = ON;');
  reopen();
  assert.equal(sql().prepare("SELECT does_services FROM staff WHERE id = (SELECT id FROM users WHERE role = 'owner')").get().does_services, 1);
});
