// Reminders, follow-ups and the message texts (docs/design/daily-running.md 1), and what merge and erase leave.
require('./helpers/midday.cjs');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startApp } = require('./helpers/app.cjs');

let app, mina, asCashier, asMina, asAccountant, today;
const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const sql = (query) => app.db.getDatabase().prepare(query);
const DAY = 86_400_000;
const day = (ahead) => new Date(Date.parse(today) + ahead * DAY).toISOString().slice(0, 10);
const client = async (name, phone) => ok(await app.call('POST', '/customers', { name, phone })).customer.id;
const book = async (body) => ok(await app.call('POST', '/appointments', {
  starts_at: `${day(30)}T10:00`, lines: [{ service_id: 'prod-1', staff_id: mina }], book_anyway: true, ...body,
})).appointment;
const reminders = async (date) => ok(await app.call('GET', `/reminders${date ? `?date=${date}` : ''}`));
const record = (body, as) => app.call('POST', '/reminders/messages', { how: 'whatsapp', ...body }, as);
const followUps = async () => ok(await app.call('GET', '/reminders/follow-ups')).rows;

/** A visit on the day `ago` days back, written straight in, since the past cannot be booked freely. */
let made = 0;
function past(who, ago, status, reason = null, phone = null) {
  const id = `past-${++made}`;
  const date = day(-ago);
  sql(`INSERT INTO appointments (id, customer_id, customer_name, customer_phone, starts_at, duration_minutes, business_date,
      status, cancel_reason, created_at, updated_at) VALUES (?, ?, 'x', ?, ?, 30, ?, ?, ?, ?, ?)`)
    .run(id, who, phone, `${date}T05:00:00.000Z`, date, status, reason, `${date}T05:00:00.000Z`, `${date}T05:00:00.000Z`);
  sql(`INSERT INTO appointment_services (id, appointment_id, sort_order, product_id, name, price, service_minutes, staff_id,
      starts_at, duration, processing, finishing, cleanup, status) VALUES (?, ?, 0, 'prod-1', 'Haircut', 100, 30, ?, ?, 30, 0, 0, 0, ?)`)
    .run(`line-${id}`, id, mina, `${date}T05:00:00.000Z`, status === 'done' ? 'done' : 'pending');
  return id;
}

before(async () => {
  app = await startApp();
  today = new Date().toISOString().slice(0, 10);
  const add = async (name, role) => {
    const { staff } = ok(await app.call('POST', '/staff', { name, email: `${name}@example.com`, password: `${name}-pass`, role }));
    return [staff.id, ok(await app.call('POST', '/auth/login', { email: `${name}@example.com`, password: `${name}-pass` }, '')).access_token];
  };
  [mina, asMina] = await add('mina', 'stylist');
  [, asCashier] = await add('cash', 'cashier');
  [, asAccountant] = await add('accounts', 'accountant');
});
after(() => app.close());

test('reminder states, and a moved visit needs a new reminder', async () => {
  const tara = await client('Tara', '98765 10001');
  past(tara, 100, 'no_show');
  const toRemind = await book({ customer_id: tara, starts_at: `${day(1)}T10:00` });
  const confirmed = await book({ customer_name: 'Conf', customer_phone: '98765 10002', starts_at: `${day(1)}T11:00` });
  ok(await app.call('PATCH', `/appointments/${confirmed.id}/status`, { status: 'confirmed', version: confirmed.version }));
  const noPhone = await book({ customer_name: 'Quiet', starts_at: `${day(1)}T12:00` });
  const cancelled = await book({ customer_name: 'Gone', starts_at: `${day(1)}T13:00` });
  ok(await app.call('PATCH', `/appointments/${cancelled.id}/status`, { status: 'cancelled', reason: 'client_cancelled', version: 1 }));

  const answer = await reminders();
  assert.deepEqual([answer.date, answer.today, answer.tomorrow, answer.to_remind], [day(1), today, day(1), 1]);
  assert.deepEqual(answer.rows.map((row) => [row.appointment_id, row.state]),
    [[toRemind.id, 'to_remind'], [confirmed.id, 'confirmed'], [noPhone.id, 'no_phone']]);
  const first = answer.rows[0];
  assert.deepEqual([first.customer_name, first.customer_phone, first.local_start, first.staff_names, first.no_shows, first.services.length],
    ['Tara', '+919876510001', `${day(1)}T10:00`, ['mina'], 1, 1]);

  // The server takes the start from the visit, never from the request.
  const { message } = ok(await record({ kind: 'reminder', appointment_id: toRemind.id, for_start: '2000-01-01T00:00:00Z' }, asCashier));
  assert.deepEqual([message.for_start, message.by_name, message.how], [toRemind.starts_at, 'cash', 'whatsapp']);
  assert.equal((await reminders(day(1))).rows[0].state, 'reminded');

  ok(await app.call('PUT', `/appointments/${toRemind.id}`, { version: toRemind.version, starts_at: `${day(1)}T14:00`, book_anyway: true }));
  const moved = (await reminders(day(1))).rows.find((row) => row.appointment_id === toRemind.id);
  assert.deepEqual([moved.state, moved.message], ['to_remind', null]);

  const start = await book({ customer_name: 'Early', customer_phone: '98765 10003', starts_at: `${today}T00:30` });
  assert.equal((await reminders(today)).rows.find((row) => row.appointment_id === start.id).state, 'past');
  assert.equal((await app.call('GET', '/reminders?date=2027-02-30')).status, 400);

  assert.equal((await record({ kind: 'reminder', appointment_id: cancelled.id })).status, 409);
  assert.equal((await record({ kind: 'reminder', appointment_id: 'none' })).status, 404);
  assert.equal((await record({ kind: 'reminder', customer_id: tara })).status, 400);
  assert.equal((await record({ kind: 'nothing', appointment_id: toRemind.id })).status, 400);
  assert.equal((await record({ kind: 'reminder', appointment_id: toRemind.id, how: 'pigeon' })).status, 400);

  // A record can be undone only on the business day it was made.
  const again = ok(await record({ kind: 'reminder', appointment_id: toRemind.id, how: 'other' })).message;
  sql('UPDATE client_messages SET business_date = ? WHERE id = ?').run(day(-1), again.id);
  assert.equal((await app.call('DELETE', `/reminders/messages/${again.id}`)).status, 409);
  sql('UPDATE client_messages SET business_date = ? WHERE id = ?').run(today, again.id);
  assert.equal(ok(await app.call('DELETE', `/reminders/messages/${again.id}`)).message.id, again.id);
  assert.equal((await app.call('DELETE', `/reminders/messages/${again.id}`)).status, 404);
});

test('the next business day skips a closed day unless something is booked on it', async () => {
  const closed = day(2);
  sql('INSERT OR REPLACE INTO opening_hours (weekday, opens, closes, closed) VALUES (?, ?, ?, 1)')
    .run(new Date(day(1)).getUTCDay(), '09:00', '21:00');
  // Tomorrow is still chosen, for the visits booked on it.
  assert.equal((await reminders()).date, day(1));
  const saved = sql('SELECT id, status FROM appointments WHERE business_date = ?').all(day(1));
  sql("UPDATE appointments SET status = 'cancelled' WHERE business_date = ?").run(day(1));
  assert.equal((await reminders()).date, closed);
  for (const row of saved) sql('UPDATE appointments SET status = ? WHERE id = ?').run(row.status, row.id);
  sql('DELETE FROM opening_hours').run();
});

test('who is to be followed up', async () => {
  const ids = {};
  const names = ['noShow', 'cameAfter', 'ticketAfter', 'booked', 'cardless', 'blocked', 'erased', 'waiting', 'lapsed', 'recent',
    'longGone', 'salonCancelled', 'oldMiss', 'byTicket'];
  for (const [index, name] of names.entries()) ids[name] = await client(name, `98765 2${String(index).padStart(4, '0')}`);
  const phoneless = await client('phoneless');
  const phoneOf = (name) => sql('SELECT phone FROM customers WHERE id = ?').get(ids[name]).phone;
  const ticket = (who, ago) => {
    const at = `${day(-ago)} 05:00:00`;
    const order = sql("INSERT INTO orders (order_number, customer_id, status, total, created_at, updated_at) VALUES (?, ?, 'completed', 100, ?, ?)")
      .run(`T-${++made}`, who, at, at).lastInsertRowid;
    sql("INSERT INTO bills (bill_number, order_id, customer_id, subtotal, total, payment_status) VALUES (?, ?, ?, 100, 100, 'paid')")
      .run(`B-${made}`, order, who);
  };

  for (const name of ['noShow', 'cameAfter', 'ticketAfter', 'booked', 'cardless', 'blocked', 'erased', 'waiting']) past(ids[name], 5, 'no_show');
  past(phoneless, 5, 'no_show');
  past(ids.cameAfter, 2, 'done');
  ticket(ids.ticketAfter, 1);
  await book({ customer_id: ids.booked, starts_at: `${day(20)}T10:00` });
  await book({ customer_name: 'someone', customer_phone: phoneOf('cardless'), starts_at: `${day(20)}T12:00` });
  ok(await app.call('PUT', `/reminders/clients/${ids.blocked}/no-follow-up`, { value: true }));
  ok(await app.call('DELETE', `/customers/${ids.erased}`));
  ok(await app.call('POST', '/waitlist', { customer_id: ids.waiting, service_ids: ['prod-1'], date_from: day(1), date_to: day(9) }));
  past(ids.lapsed, 90, 'done');
  past(ids.recent, 20, 'done');
  past(ids.longGone, 60 + 366, 'done');
  past(ids.salonCancelled, 70, 'done');
  past(ids.salonCancelled, 3, 'cancelled', 'salon_cancelled');
  past(ids.oldMiss, 15, 'cancelled', 'late_cancel');
  ticket(ids.byTicket, 100);

  const rows = await followUps();
  const named = (found) => found.map((row) => row.customer_name);
  assert.deepEqual(named(rows), ['noShow', 'salonCancelled', 'lapsed', 'byTicket']);
  assert.deepEqual(rows.map((row) => [row.reason, row.last_date]),
    [['missed', day(-5)], ['not_back', day(-70)], ['not_back', day(-90)], ['not_back', day(-100)]]);
  assert.deepEqual([rows[0].services, rows[0].staff_name, rows[0].hidden, rows[0].message], [['Haircut'], 'mina', false, null]);

  // The number of days is a setting.
  ok(await app.call('PUT', '/reminders/settings', { follow_up_days: 20 }));
  assert.ok(named(await followUps()).includes('recent'));
  ok(await app.call('PUT', '/reminders/settings', { follow_up_days: 60 }));

  ok(await record({ kind: 'follow_up', customer_id: ids.noShow }));
  const hidden = await followUps();
  assert.deepEqual([hidden.at(-1).customer_name, hidden.at(-1).hidden], ['noShow', true]);
  assert.ok(hidden.at(-1).message);
  sql("UPDATE client_messages SET business_date = ? WHERE customer_id = ? AND kind = 'follow_up'").run(day(-30), ids.noShow);
  assert.deepEqual([(await followUps())[0].customer_name, (await followUps())[0].hidden], ['noShow', false]);

  assert.equal((await record({ kind: 'follow_up', customer_id: ids.blocked })).status, 409);
  assert.equal((await record({ kind: 'follow_up', customer_id: ids.erased })).status, 409);
  assert.equal((await record({ kind: 'follow_up', customer_id: 'nobody' })).status, 404);
  assert.equal(ok(await app.call('GET', `/clients/${ids.blocked}/card`)).client.no_follow_up, true);
  assert.equal((await app.call('PUT', `/reminders/clients/${ids.blocked}/no-follow-up`, { value: 'yes' })).status, 400);
  assert.equal((await app.call('PUT', '/reminders/clients/nobody/no-follow-up', { value: true })).status, 404);
});

test('message settings: limits, and who may change them', async () => {
  const put = (body, as) => app.call('PUT', '/reminders/settings', body, as);
  assert.equal(ok(await put({ reminder_text: '  Hi {client}  ', follow_up_days: 7 })).settings.reminder_text, 'Hi {client}');
  assert.equal(ok(await put({ waitlist_text: 'x'.repeat(500) })).settings.reminder_text, 'Hi {client}');
  for (const bad of [
    { follow_up_days: 6 }, { follow_up_days: 366 }, { follow_up_days: 7.5 }, { follow_up_days: '60' },
    { reminder_text: 'x'.repeat(501) }, { follow_up_text: 5 },
  ]) assert.equal((await put(bad)).status, 400, JSON.stringify(bad));
  assert.equal(ok(await put({ follow_up_days: 365 })).settings.follow_up_days, 365);
  assert.equal(ok(await app.call('GET', '/reminders/settings', undefined, asCashier)).settings.follow_up_days, 365);
  assert.equal((await put({ follow_up_days: 60 }, asCashier)).status, 403);
  for (const key of ['message_reminder_text', 'message_follow_up_text', 'message_waitlist_text', 'follow_up_days']) {
    assert.equal((await app.call('PUT', `/settings/${key}`, { value: '1' })).status, 400, key);
  }
  ok(await put({ follow_up_days: 60 }));
});

test('stylists and accountants reach none of it', async () => {
  for (const as of [asMina, asAccountant]) {
    for (const [method, path] of [
      ['GET', '/reminders'], ['GET', '/reminders/follow-ups'], ['POST', '/reminders/messages'], ['DELETE', '/reminders/messages/x'],
      ['GET', '/reminders/settings'], ['PUT', '/reminders/settings'], ['PUT', '/reminders/clients/x/no-follow-up'],
      ['GET', '/waitlist'], ['GET', '/waitlist/matches'], ['POST', '/waitlist'], ['PUT', '/waitlist/x'], ['POST', '/waitlist/x/close'],
      ['POST', '/waitlist/x/reopen'], ['GET', '/waitlist/x/openings'],
    ]) assert.equal((await app.call(method, path, method === 'GET' ? undefined : {}, as)).status, 403, `${method} ${path}`);
  }
});

/** Every text of every table that holds the value. */
function holding(value) {
  const tables = sql("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  return tables.flatMap(({ name }) => (sql(`SELECT * FROM "${name}"`).all()
    .some((row) => Object.values(row).some((cell) => typeof cell === 'string' && cell.includes(value))) ? [name] : []));
}

test('merging moves entries, records and "do not message"; erasing leaves nothing behind', async () => {
  const kept = await client('Keptcard');
  const gone = await client('Goneperson', '98765 30001');
  ok(await app.call('PUT', `/reminders/clients/${gone}/no-follow-up`, { value: true }));
  const waitFor = (body) => app.call('POST', '/waitlist', { service_ids: ['prod-1'], date_from: day(1), date_to: day(9), ...body });
  const carded = ok(await waitFor({ customer_id: gone })).entry;
  const cardless = ok(await waitFor({ customer_name: 'Goneperson too', customer_phone: '98765 30001' })).entry;
  ok(await record({ kind: 'waitlist', waitlist_id: carded.id, for_start: null }));
  const visit = await book({ customer_id: gone, starts_at: `${day(40)}T10:00` });
  ok(await record({ kind: 'reminder', appointment_id: visit.id }));

  ok(await app.call('POST', '/clients/merge', { keep_id: kept, merge_id: gone }));
  assert.equal(sql('SELECT no_follow_up FROM customers WHERE id = ?').get(kept).no_follow_up, 1);
  assert.deepEqual(sql('SELECT customer_id AS id, customer_name AS name FROM waitlist WHERE id IN (?, ?)').all(carded.id, cardless.id),
    [{ id: kept, name: 'Keptcard' }, { id: kept, name: 'Keptcard' }]);
  assert.equal(sql('SELECT COUNT(*) AS n FROM client_messages WHERE customer_id = ?').get(kept).n, 2);
  assert.equal(sql('SELECT COUNT(*) AS n FROM client_messages WHERE customer_id = ?').get(gone).n, 0);

  // A booking and an entry without a card under their phone are theirs too, and so are their records.
  const loose = await book({ customer_name: 'Keptcard loose', customer_phone: '98765 30001', starts_at: `${day(41)}T10:00` });
  ok(await record({ kind: 'reminder', appointment_id: loose.id }));
  const stray = ok(await waitFor({ customer_name: 'Keptcard stray', customer_phone: '98765 30001' })).entry;
  ok(await record({ kind: 'waitlist', waitlist_id: stray.id, for_start: `${day(2)}T05:00:00Z` }));
  for (const row of [visit, loose]) {
    ok(await app.call('PATCH', `/appointments/${row.id}/status`, { status: 'cancelled', reason: 'client_cancelled', version: 1 }));
  }
  // Waiting entries do not stop an erase.
  ok(await app.call('DELETE', `/customers/${kept}`));
  assert.equal(sql('SELECT COUNT(*) AS n FROM waitlist WHERE id IN (?, ?, ?)').get(carded.id, cardless.id, stray.id).n, 0);
  assert.equal(sql('SELECT COUNT(*) AS n FROM client_messages WHERE customer_id = ? OR appointment_id IN (?, ?)')
    .get(kept, visit.id, loose.id).n, 0);
  assert.deepEqual(holding('Keptcard'), []);
  assert.deepEqual(holding('9876530001'), []);
});

test('follow-ups stay quick with many clients and visits', async () => {
  const db = app.db.getDatabase();
  db.transaction(() => {
    const add = sql("INSERT INTO customers (id, name, phone) VALUES (?, ?, ?)");
    for (let i = 0; i < 5000; i++) add.run(`many-${i}`, `Many ${i}`, `+9170000${String(i).padStart(5, '0')}`);
    for (let i = 0; i < 20000; i++) past(`many-${i % 5000}`, 30 + (i % 97) * 4, i % 11 === 0 ? 'no_show' : 'done');
  })();
  await followUps();
  const started = performance.now();
  const rows = await followUps();
  const took = performance.now() - started;
  console.log(`follow-ups with 5,000 clients and 20,000 visits: ${took.toFixed(0)} ms`);
  assert.equal(rows.length, 200);
  // The aim is under 200 ms; the limit here leaves room for a slow machine.
  assert.ok(took < 1500, `${took} ms`);
});
