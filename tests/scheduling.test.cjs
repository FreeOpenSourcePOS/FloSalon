const { test } = require('node:test');
const assert = require('node:assert/strict');
const s = require('../dist/shared/scheduling');
const { CLASH_SEVERITY, VISIT_STATUSES } = require('../dist/shared/scheduling-types');

// UTC store unless a test says otherwise. 2027-03-01 is a Monday.
const at = (time, date = '2027-03-01') => `${date}T${time}:00.000Z`;
const ms = (time, date) => Date.parse(at(time, date));
const hm = (parts) => parts.map((p) => `${new Date(p.start).toISOString().slice(11, 16)}-${new Date(p.end).toISOString().slice(11, 16)}`);
const NOW = new Date(at('08:00'));

let n = 0;
const line = (over = {}) => ({
  id: `l${++n}`, service_id: 'cut', staff_id: 'asha', requested: false, resource_id: null, starts_at: at('10:00'),
  duration: 60, processing: 0, finishing: 0, cleanup: 0, status: 'pending', started_at: null, done_at: null, ...over,
});
const visit = (lines, over = {}) => ({
  id: `v${++n}`, customer_id: null, status: 'booked', source: 'booked', token: null, arrived_at: null, lines: [].concat(lines), ...over,
});
const person = (id, over = {}) => ({
  id, name: id[0].toUpperCase() + id.slice(1), does_services: true, category_ids: [], services: [], left_on: null, ...over,
});
const room = (over = {}) => ({ id: 'r1', name: 'Room 1', kind: 'room', group_name: 'Facial', capacity: 1, is_active: true, sort_order: 0, ...over });
const block = (kind, from, to, over = {}) => ({ id: `b${++n}`, kind, staff_id: null, resource_id: null, starts_at: from, ends_at: to, ...over });
const data = (over = {}) => ({
  timezone: 'UTC', business_day_start: '00:00', staff: [person('asha'), person('ravi')],
  services: [{ id: 'cut', category_id: 'hair' }, { id: 'wax', category_id: 'skin' }], resources: [room()],
  opening_hours: [], shift_patterns: [], shift_changes: [], blocks: [], visits: [], ...over,
});
const check = (v, d, now = NOW, paid) => s.checkVisit(v, d, now, paid).clashes;
const types = (v, d, now, paid) => [...new Set(check(v, d, now, paid).map((c) => c.type))].sort();

test('3.2: which parts of a line keep the person, client and resource busy', () => {
  const full = line({ duration: 30, processing: 20, finishing: 10, cleanup: 5 });
  const blocks = s.lineBlocks(full);
  assert.deepEqual(hm(blocks.staff), ['10:00-10:30', '10:50-11:00', '11:00-11:05']);
  assert.deepEqual(hm(blocks.client), ['10:00-11:00']);
  assert.deepEqual(hm(blocks.resource), ['10:00-11:05']);

  const d = data({ visits: [visit({ ...full, resource_id: 'r1' }, { customer_id: 'c1' })] });
  const probe = (starts, minutes, over) => types(visit(line({ starts_at: at(starts), duration: minutes, ...over }), { customer_id: over.customer_id ?? null }), d);
  const sameClient = (starts, minutes) => types(visit(line({ starts_at: at(starts), duration: minutes, staff_id: 'ravi' }), { customer_id: 'c1' }), d);
  const sameRoom = (starts, minutes) => probe(starts, minutes, { staff_id: 'ravi', resource_id: 'r1' });
  // Active: all busy.
  assert.deepEqual([probe('10:10', 10, {}), sameClient('10:10', 10), sameRoom('10:10', 10)], [['staff_busy'], ['client_busy'], ['resource_full']]);
  // Processing: the person is free.
  assert.deepEqual([probe('10:30', 20, {}), sameClient('10:30', 20), sameRoom('10:30', 20)], [[], ['client_busy'], ['resource_full']]);
  // Finishing: all busy.
  assert.deepEqual([probe('10:50', 10, {}), sameClient('10:50', 10), sameRoom('10:50', 10)], [['staff_busy'], ['client_busy'], ['resource_full']]);
  // Clean-up: the client is free.
  assert.deepEqual([probe('11:00', 5, {}), sameClient('11:00', 5), sameRoom('11:00', 5)], [['cleanup_only'], [], ['resource_full']]);
  // Ends may touch, on both sides.
  assert.deepEqual([probe('11:05', 30, {}), sameRoom('11:05', 30), probe('09:00', 60, {})], [[], [], []]);
});

test('3.5: every clash and its severity', () => {
  const busy = visit(line(), { customer_id: 'c1' });
  const expect = (type, severity, v, d, now, paid) => {
    const found = check(v, d, now, paid);
    assert.deepEqual([...new Set(found.map((c) => c.type))], [type], type);
    assert.equal(found[0].severity, severity, type);
    assert.equal(CLASH_SEVERITY[type], severity);
  };
  expect('staff_busy', 'warn', visit(line()), data({ visits: [busy] }));
  expect('cleanup_only', 'warn', visit(line({ starts_at: at('11:00') })), data({ visits: [visit(line({ cleanup: 10 }))] }));
  expect('outside_hours', 'warn', visit(line({ starts_at: at('20:30') })), data());
  expect('outside_hours', 'warn', visit(line()), data({ opening_hours: [{ weekday: 1, opens: '09:00', closes: '21:00', closed: true }] }));
  const shift = { staff_id: 'asha', weekday: 1, starts: '12:00', ends: '18:00', breaks: [] };
  expect('outside_hours', 'warn', visit(line()), data({ shift_patterns: [shift] }));
  expect('on_break', 'warn', visit(line()), data({ shift_patterns: [{ ...shift, starts: '09:00', breaks: [{ starts: '10:30', ends: '10:45' }] }] }));
  expect('on_break', 'warn', visit(line()), data({ blocks: [block('break', at('10:30'), at('10:45'), { staff_id: 'asha' })] }));
  expect('client_busy', 'warn', visit(line({ staff_id: 'ravi' }), { customer_id: 'c1' }), data({ visits: [busy] }));
  expect('blocked_time', 'warn', visit(line()), data({ blocks: [block('blocked', at('10:00'), at('11:00'), { staff_id: 'asha' })] }));
  expect('staff_on_leave', 'override', visit(line()), data({ blocks: [block('leave', at('00:00'), at('23:59'), { staff_id: 'asha' })] }));
  expect('salon_closed', 'override', visit(line()), data({ blocks: [block('closed', at('00:00'), at('23:59'))] }));
  expect('resource_full', 'override', visit(line({ staff_id: 'ravi', resource_id: 'r1' })), data({ visits: [visit(line({ resource_id: 'r1' }))] }));
  expect('resource_out_of_use', 'override', visit(line({ resource_id: 'r1' })), data({ resources: [room({ is_active: false })] }));
  expect('service_not_offered', 'override', visit(line()), data({ staff: [person('asha', { category_ids: ['skin'] })] }));
  expect('service_not_offered', 'override', visit(line()), data({ staff: [person('asha', { services: [{ service_id: 'cut', offered: false }] })] }));
  expect('staff_unavailable', 'never', visit(line()), data({ staff: [person('asha', { left_on: '2027-01-01' })] }));
  expect('staff_unavailable', 'never', visit(line()), data({ staff: [person('asha', { does_services: false })] }));
  const skipped = s.resolveStart('2027-03-28', '01:30', 'x', { timezone: 'Europe/London', business_day_start: '00:00' });
  assert.deepEqual([skipped.clash.type, skipped.clash.severity], ['time_skipped', 'never']);
  const paidLine = line();
  const saved = visit(paidLine, { status: 'done' });
  const moved = { ...saved, lines: [{ ...paidLine, starts_at: at('12:00') }] };
  expect('visit_locked', 'never', moved, data({ visits: [saved] }), NOW, [paidLine.id]);
  expect('visit_locked', 'never', { ...saved, lines: [] }, data({ visits: [saved] }), NOW, [paidLine.id]);
  assert.deepEqual(check(saved, data({ visits: [saved] }), NOW, [paidLine.id]), []);
  expect('visit_locked', 'never', visit(line(), { status: 'cancelled' }), data());
  expect('visit_locked', 'never', visit(line(), { status: 'no_show' }), data());
  // A start in the past is only a note.
  assert.deepEqual(s.checkVisit(visit(line()), data(), new Date(at('12:00'))), { clashes: [], inPast: true });
});

test('a visit is checked against its own lines, and every clash is returned', () => {
  const a = line({ cleanup: 10, resource_id: 'r1' });
  const next = line({ starts_at: at('11:00'), resource_id: 'r1' });
  assert.deepEqual(types(visit([a, next]), data()), []);
  assert.deepEqual(types(visit([line(), line()]), data()), ['staff_busy']);
  assert.deepEqual(types(visit([line(), line({ staff_id: 'ravi' })], { customer_id: 'c1' }), data()), []);
  const bad = visit(line({ starts_at: at('22:00'), resource_id: 'r1' }));
  assert.deepEqual(types(bad, data({ resources: [room({ is_active: false })] })), ['outside_hours', 'resource_out_of_use']);
  // The saved copy of the same visit is ignored; cancelled visits hold nothing.
  const saved = visit(line());
  assert.deepEqual(types(saved, data({ visits: [saved, visit(line(), { status: 'cancelled' })] })), []);
});

test('capacity counts how many run at one moment', () => {
  const booking = (from, minutes) => visit(line({ staff_id: null, resource_id: 'r1', starts_at: at(from), duration: minutes }));
  const d = data({ resources: [room({ capacity: 2 })], visits: [booking('10:00', 30), booking('10:30', 30)] });
  assert.deepEqual(types(booking('10:15', 30), d), []);
  d.visits.push(booking('10:15', 30));
  assert.deepEqual(types(booking('10:20', 5), d), ['resource_full']);
  assert.deepEqual(types(booking('10:45', 30), d), []);
});

test('shifts: patterns, dated changes, no pattern and past midnight', () => {
  const d = data({
    opening_hours: [{ weekday: 1, opens: '18:00', closes: '02:00', closed: false }],
    shift_patterns: [{ staff_id: 'asha', weekday: 1, starts: '20:00', ends: '02:00', breaks: [{ starts: '00:30', ends: '00:45' }] }],
  });
  assert.deepEqual(hm(s.openingWindow('2027-03-01', d)), ['18:00-02:00']);
  assert.equal(s.shiftFor('2027-03-01', 'asha', d).shift[0].end, ms('02:00', '2027-03-02'));
  assert.equal(s.shiftFor('2027-03-01', 'asha', d).breaks[0].start, ms('00:30', '2027-03-02'));
  assert.deepEqual(s.shiftFor('2027-03-02', 'asha', d).shift, []); // pattern set, no row
  assert.deepEqual(hm(s.shiftFor('2027-03-01', 'ravi', d).shift), ['18:00-02:00']); // no pattern
  assert.deepEqual(hm(s.shiftFor('2027-03-02', 'ravi', d).shift), ['09:00-21:00']); // default hours

  const late = (time, staff) => types(visit(line({ staff_id: staff, starts_at: at(time, '2027-03-02'), duration: 30 })), d);
  assert.deepEqual([late('01:00', 'asha'), late('01:00', 'ravi'), late('00:30', 'asha')], [[], [], ['on_break']]);
  assert.deepEqual(late('01:45', 'asha'), ['outside_hours']);
  assert.deepEqual(types(visit(line({ starts_at: at('23:30'), duration: 90, staff_id: 'ravi' })), d), []);

  d.shift_changes = [
    { staff_id: 'asha', date: '2027-03-01', off: true, starts: null, ends: null, breaks: [] },
    { staff_id: 'asha', date: '2027-03-02', off: false, starts: '10:00', ends: '14:00', breaks: [] },
  ];
  assert.deepEqual(s.shiftFor('2027-03-01', 'asha', d).shift, []);
  assert.deepEqual(hm(s.shiftFor('2027-03-02', 'asha', d).shift), ['10:00-14:00']);

  const sheet = s.resolveStart('2027-03-05', '01:00', 'x', { timezone: 'UTC', business_day_start: '04:00' });
  assert.equal(sheet.starts_at, at('01:00', '2027-03-06'));
});

test('both daylight saving days in two zones', () => {
  const zones = [
    // zone, spring date, skipped, autumn date, repeated, first pass in UTC
    ['Europe/London', '2027-03-28', '01:30', '2027-10-31', '01:30', '2027-10-31T00:30:00.000Z'],
    ['America/New_York', '2027-03-14', '02:30', '2027-11-07', '01:30', '2027-11-07T05:30:00.000Z'],
    ['Australia/Sydney', '2027-10-03', '02:30', '2027-04-04', '02:30', '2027-04-03T15:30:00.000Z'],
  ];
  for (const [timezone, spring, skipped, autumn, repeated, first] of zones) {
    const store = { timezone, business_day_start: '00:00' };
    assert.equal(s.resolveStart(spring, skipped, 'x', store).clash.type, 'time_skipped', timezone);
    assert.equal(s.resolveStart(autumn, repeated, 'x', store).starts_at, first, timezone);
    const d = data({ timezone, opening_hours: [0, 6].map((weekday) => ({ weekday, opens: '00:00', closes: '00:00', closed: false })) });
    const hours = (date) => s.openingWindow(date, d).reduce((sum, p) => sum + (p.end - p.start) / 3600000, 0);
    assert.deepEqual([hours(spring), hours(autumn)], [23, 25], timezone);
    // A shift starting in the skipped hour starts at the next real minute.
    d.shift_changes = [{ staff_id: 'asha', date: spring, off: false, starts: skipped, ends: '12:00', breaks: [] }];
    const { starts_at } = s.resolveStart(spring, `0${Number(skipped.slice(0, 2)) + 1}:00`, 'x', store);
    assert.equal(s.shiftFor(spring, 'asha', d).shift[0].start, Date.parse(starts_at), timezone);
    // Lengths are real minutes.
    const [client] = s.lineBlocks(line({ starts_at: first, duration: 90 })).client;
    assert.equal(client.end - client.start, 90 * 60000);
  }
});

test('line timing: in series, together, moving and starting late', () => {
  const made = s.timeLines([line({ duration: 30, processing: 15 }), line({ sameTime: true, duration: 20 }), line({ duration: 30 })], at('10:00'));
  assert.deepEqual(made.map((l) => l.starts_at), [at('10:00'), at('10:00'), at('10:45')]);
  assert.ok(!('sameTime' in made[1]));

  const lines = [line({ status: 'done' }), line({ starts_at: at('11:00') }), line({ starts_at: at('12:30') })];
  assert.deepEqual(s.moveVisit(lines, at('14:00')).map((l) => l.starts_at), [at('10:00'), at('14:00'), at('15:30')]);

  const day = [line(), line({ starts_at: at('10:00'), staff_id: 'ravi' }), line({ starts_at: at('11:00') }), line({ starts_at: null })];
  const started = s.startLine(day, day[0].id, new Date(at('10:20')));
  assert.deepEqual(started.map((l) => l.starts_at), [at('10:00'), at('10:00'), at('11:20'), null]);
  assert.deepEqual([started[0].status, started[0].started_at], ['in_progress', at('10:20')]);
  assert.equal(s.startLine(started, day[0].id, new Date(at('10:40'))), started);
  assert.equal(s.startLine(day, day[0].id, new Date(at('09:50')))[2].starts_at, at('11:00'));
  const walkIn = s.startLine([line({ starts_at: null })], `l${n}`, new Date(at('10:20')))[0];
  assert.equal(walkIn.starts_at, at('10:20'));
  // Other visits do not move, and the late line now clashes with them.
  const other = visit(line({ starts_at: at('11:00') }));
  assert.deepEqual(types(visit(started[0]), data({ visits: [other] }), new Date(at('10:20'))), ['staff_busy']);
});

test('free people, any available, resources and longest idle', () => {
  const staff = [person('asha'), person('ravi'), person('bina'), person('gone', { left_on: '2027-01-01' })];
  const busy = visit(line({ staff_id: 'bina' }));
  const earlier = visit(line({ staff_id: 'asha', starts_at: at('09:00'), duration: 30, status: 'done', done_at: at('09:30') }));
  const d = data({ staff, visits: [busy, earlier], resources: [room(), room({ id: 'r2', sort_order: 1 }), room({ id: 'x', group_name: 'Wash' })] });
  const slot = line({ staff_id: null });
  const v = visit(slot);
  const names = (people) => people.map((p) => p.id);
  assert.deepEqual(names(s.freePeople(v, slot.id, d, NOW)), ['asha', 'ravi']);
  assert.equal(s.anyAvailable(v, slot.id, d, NOW).id, 'ravi');
  assert.deepEqual(names(s.longestIdle(v, slot.id, d, new Date(at('10:00')))), ['ravi', 'asha']);

  assert.equal(s.freeResource(v, slot.id, 'Facial', d, NOW), 'r1');
  d.visits.push(visit(line({ staff_id: null, resource_id: 'r1' })));
  assert.equal(s.freeResource(v, slot.id, 'Facial', d, NOW), 'r2');
  d.blocks = [block('blocked', at('10:00'), at('11:00'), { resource_id: 'r2' })];
  assert.equal(s.freeResource(v, slot.id, 'Facial', d, NOW), null);

  // A running line that is over time still holds its person.
  const running = visit(line({ status: 'in_progress', started_at: at('10:00') }), { status: 'in_service' });
  const later = line({ staff_id: null, starts_at: null });
  assert.deepEqual(names(s.freePeople(visit(later), later.id, data({ visits: [running] }), new Date(at('11:30')))), ['ravi']);
});

test('3.6: status changes', () => {
  const d = data();
  const desk = { can_manage: true, staff_id: null };
  const own = { can_manage: false, staff_id: 'asha' };
  const other = { can_manage: false, staff_id: 'ravi' };
  const now = new Date(at('12:00'));
  const v = (status, lineStatus = 'pending', over = {}) => visit(line({ status: lineStatus }), { status, ...over });
  const ask = (from, to, extra = {}, lineStatus) =>
    s.statusRefusal(v(from, lineStatus), { to, actor: desk, now, cancelReason: 'duplicate', ...extra }, d);
  const needs = { in_service: 'in_progress', done: 'done' };

  const table = {
    booked: ['confirmed', 'arrived', 'cancelled', 'no_show', 'in_service', 'done'],
    confirmed: ['booked', 'arrived', 'cancelled', 'no_show', 'in_service', 'done'],
    arrived: ['booked', 'cancelled', 'in_service', 'done'],
    in_service: ['done', 'arrived'],
    done: ['in_service'],
    cancelled: ['booked'],
    no_show: ['booked'],
  };
  for (const from of VISIT_STATUSES) {
    for (const to of VISIT_STATUSES) {
      if (from === to) continue;
      const lineStatus = from === 'in_service' && to === 'arrived' ? 'pending' : needs[to];
      assert.equal(ask(from, to, {}, lineStatus), table[from].includes(to) ? null : 'not_allowed', `${from} -> ${to}`);
    }
  }
  const by = (actor, from, to, lineStatus) => ask(from, to, { actor }, lineStatus);
  assert.equal(by(own, 'booked', 'arrived'), null);
  assert.equal(by(own, 'confirmed', 'arrived'), null);
  assert.equal(by(own, 'arrived', 'in_service', 'in_progress'), null);
  assert.equal(by(own, 'in_service', 'done', 'done'), null);
  assert.equal(by(other, 'booked', 'arrived'), 'permission');
  for (const [from, to] of [['booked', 'confirmed'], ['booked', 'cancelled'], ['booked', 'no_show'], ['arrived', 'booked'],
    ['arrived', 'done'], ['in_service', 'arrived'], ['done', 'in_service'], ['cancelled', 'booked']]) {
    assert.equal(by(own, from, to), 'permission', `${from} -> ${to}`);
  }
  assert.equal(ask('booked', 'no_show', { now: NOW }), 'before_start');
  assert.equal(ask('arrived', 'in_service'), 'no_started_line');
  assert.equal(ask('in_service', 'done', {}, 'in_progress'), 'lines_open');
  assert.equal(ask('in_service', 'arrived', {}, 'done'), 'lines_started');
  const yesterday = v('in_service', 'pending', { arrived_at: at('12:00', '2027-02-28') });
  assert.equal(s.statusRefusal(yesterday, { to: 'arrived', actor: desk, now }, d), 'another_day');
  assert.equal(ask('done', 'in_service', { paid: true }, 'done'), 'paid');
  assert.equal(ask('booked', 'cancelled', { paid: true }), 'paid');
  assert.equal(ask('booked', 'cancelled', { cancelReason: null }), 'reason_required');
  assert.equal(ask('booked', 'cancelled', { cancelReason: 'other', note: ' ' }), 'note_required');
  assert.equal(ask('booked', 'cancelled', { cancelReason: 'other', note: 'moved away' }), null);
  assert.equal(ask('arrived', 'arrived'), null); // repeatable
  assert.equal(ask('booked', 'booked'), 'not_allowed');
});

test('stages come from the status and the bills', () => {
  assert.equal(s.visitStage('arrived'), 'waiting');
  assert.equal(s.visitStage('in_service', [{ total: 100, paid: 100 }]), 'in_service');
  assert.equal(s.visitStage('done'), 'ready_to_pay');
  assert.equal(s.visitStage('done', [{ total: 100, paid: 40 }]), 'part_paid');
  assert.equal(s.visitStage('done', [{ total: 100, paid: 100 }, { total: 50, paid: 0 }]), 'part_paid');
  assert.equal(s.visitStage('done', [{ total: 0.3, paid: 0.1 + 0.2 }]), 'paid');
  assert.equal(s.visitStage('cancelled'), 'cancelled');
});

test('queue order, next client and wait estimates', () => {
  const walk = (token, over = {}, at_ = `1${token}`) => visit(line({ starts_at: null, staff_id: null, ...over }),
    { status: 'arrived', source: 'walk_in', token, arrived_at: at(`09:0${token}`) });
  const first = walk(1);
  const second = walk(2, { staff_id: 'ravi', requested: true });
  const third = walk(3, { service_id: 'wax' });
  const d = data({ visits: [third, second, first] });
  assert.deepEqual(s.queueOrder(d.visits).map((v) => v.token), [1, 2, 3]);
  assert.deepEqual(s.queueOrder([first, { ...third, queue_at: at('09:00') }]).map((v) => v.token), [3, 1]);
  assert.equal(s.nextClientFor('ravi', d), second);
  assert.equal(s.nextClientFor('asha', d), first);

  d.visits.push(visit(line({ status: 'in_progress', started_at: at('09:30'), duration: 42 }), { status: 'in_service' }));
  d.staff = [person('asha'), person('ravi', { category_ids: ['hair'] })];
  const waits = s.waitEstimates(d, new Date(at('09:30')));
  // Ravi takes token 1 now; Ravi is asked for by token 2; Asha is free at 10:12 for token 3.
  assert.deepEqual([waits.get(first.id), waits.get(second.id), waits.get(third.id)], [0, 60, 45]);
  d.staff = [person('ravi', { category_ids: ['hair'] })];
  assert.equal(s.waitEstimates(d, new Date(at('09:30'))).get(third.id), null);
});

test('a day of 300 visits is checked quickly', () => {
  const staff = Array.from({ length: 20 }, (_, i) => person(`p${i}`));
  const visits = Array.from({ length: 300 }, (_, i) =>
    visit(line({ staff_id: `p${i % 20}`, starts_at: new Date(ms('09:00') + Math.floor(i / 20) * 45 * 60000).toISOString(), duration: 45 })));
  const d = data({ timezone: 'Asia/Kolkata', staff, visits, opening_hours: [0, 1, 2].map((weekday) => ({ weekday, opens: '00:00', closes: '00:00', closed: false })) });
  const started = process.hrtime.bigint();
  for (const v of visits) assert.deepEqual(check(v, d), []);
  const took = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(took < 3000, `${took} ms for all 300`);
});
