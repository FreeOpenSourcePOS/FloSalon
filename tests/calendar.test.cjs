// The arithmetic of the calendar screen: columns, overlaps, positions, snapping, keys and changes.
const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../dist/shared/calendar');

const NY = 'America/New_York';
const span = (id, start, end) => ({ id, start, end });

test('blocks that share time sit side by side, blocks that only touch do not', () => {
  const lanes = c.layoutLanes([span('a', 0, 60), span('b', 30, 90), span('c', 60, 120), span('d', 120, 150), span('e', 0, 30)]);
  const got = Object.fromEntries([...lanes].map(([id, l]) => [id, [l.lane, l.lanes]]));
  // e starts with a and shares its group; c takes the lane a left.
  assert.deepEqual(got, { a: [0, 2], e: [1, 2], b: [1, 2], c: [0, 2], d: [0, 1] });
  assert.equal(c.layoutLanes([]).size, 0);
});

test('the axis takes whole hours, and gaps are what nothing covers', () => {
  assert.deepEqual(c.axisRange([], { start: 540, end: 1260 }), { start: 540, end: 1260 });
  assert.deepEqual(c.axisRange([{ start: 555, end: 600 }, { start: 700, end: 1265 }], { start: 0, end: 60 }), { start: 540, end: 1320 });
  assert.deepEqual(c.gaps({ start: 0, end: 600 }, [{ start: 300, end: 360 }, { start: 60, end: 120 }, { start: 90, end: 100 }]),
    [{ start: 0, end: 60 }, { start: 120, end: 300 }, { start: 360, end: 600 }]);
  assert.deepEqual(c.gaps({ start: 60, end: 120 }, [{ start: 0, end: 600 }]), []);
  assert.deepEqual(c.gaps({ start: 60, end: 120 }, [{ start: 600, end: 700 }]), [{ start: 60, end: 120 }]);
});

test('a drag snaps to quarter hours and stays on the axis', () => {
  assert.equal(c.snap(7), 0);
  assert.equal(c.snap(8), 15);
  const range = { start: 540, end: 1260 };
  assert.equal(c.dragStart(633, 20, range), 615);
  assert.equal(c.dragStart(100, 0, range), 540);
  assert.equal(c.dragStart(2000, 0, range), 1245);
  assert.equal(c.dragLength(661, 600), 60);
  assert.equal(c.dragLength(500, 600), 15);
});

test('a day column counts real minutes, so a clock change day is 23 or 25 hours', () => {
  for (const [date, next, hours] of [['2027-03-14', '2027-03-15', 23], ['2027-11-07', '2027-11-08', 25], ['2027-06-01', '2027-06-02', 24]]) {
    assert.equal((c.dayOrigin(next, NY, '00:00') - c.dayOrigin(date, NY, '00:00')) / 3_600_000, hours, date);
  }
  const spring = c.dayScale('2027-03-14', NY, '00:00');
  assert.equal(spring.toLocal(90), '2027-03-14T01:30');
  assert.equal(spring.toLocal(120), '2027-03-14T03:00');
  assert.equal(spring.toMin(c.instantOf('2027-03-14T10:00', NY)), 540);
  assert.equal(c.instantOf('2027-03-14T02:30', NY), null);

  const autumn = c.dayScale('2027-11-07', NY, '00:00');
  assert.equal(autumn.toLocal(60), '2027-11-07T01:00');
  assert.equal(autumn.toLocal(120), '2027-11-07T01:00');
  assert.equal(autumn.toMin(c.instantOf('2027-11-07T10:00', NY)), 660);
});

test('a business day runs past midnight', () => {
  const day = c.dayScale('2027-03-01', 'Asia/Kolkata', '05:00');
  assert.equal(day.toLocal(0), '2027-03-01T05:00');
  assert.equal(day.toLocal(20 * 60), '2027-03-02T01:00');
  assert.equal(day.toMin(c.instantOf('2027-03-02T01:00', 'Asia/Kolkata')), 1200);
  assert.equal(c.localOnDay('2027-03-01', '01:00', '05:00'), '2027-03-02T01:00');
  assert.equal(c.localOnDay('2027-03-01', '05:00', '05:00'), '2027-03-01T05:00');
  assert.deepEqual(c.dayOfLocal('2027-03-01T01:00', '05:00'), { date: '2027-02-28', time: '01:00', afterMidnight: true });
  assert.deepEqual(c.dayOfLocal('2027-03-01T05:00', '05:00'), { date: '2027-03-01', time: '05:00', afterMidnight: false });
});

test('a week column counts wall clock minutes, the same on every day', () => {
  for (const date of ['2027-03-13', '2027-03-14', '2027-11-07']) {
    const wall = c.wallScale(date, NY);
    assert.equal(wall.toMin(c.instantOf(`${date}T10:00`, NY)), 600, date);
    assert.equal(wall.toLocal(600), `${date}T10:00`);
    assert.equal(wall.toLocal(1500), `${c.addDays(date, 1)}T01:00`);
  }
  assert.deepEqual(c.weekDates('2027-03-14'), ['2027-03-08', '2027-03-09', '2027-03-10', '2027-03-11', '2027-03-12', '2027-03-13', '2027-03-14']);
  assert.equal(c.weekDates('2027-03-15')[0], '2027-03-15');
});

test('arrows go between free quarter hours and blocks', () => {
  const range = { start: 0, end: 240 };
  const columns = [[span('a', 30, 90), span('b', 45, 75)], [span('c', 0, 60)]];
  const step = (cursor, arrow) => c.cursorStep(cursor, arrow, columns, range);
  assert.deepEqual(step({ col: 0, min: 0 }, 'down'), { col: 0, min: 15 });
  assert.deepEqual(step({ col: 0, min: 15 }, 'down'), { col: 0, min: 30, id: 'a' });
  // Right passes through the blocks side by side, then on to the next column.
  const b = step({ col: 0, min: 30, id: 'a' }, 'right');
  assert.deepEqual(b, { col: 0, min: 45, id: 'b' });
  assert.deepEqual(step(b, 'right'), { col: 1, min: 0, id: 'c' });
  assert.deepEqual(step({ col: 1, min: 0, id: 'c' }, 'right'), { col: 1, min: 0, id: 'c' });
  assert.deepEqual(step({ col: 1, min: 0, id: 'c' }, 'down'), { col: 1, min: 60 });
  assert.deepEqual(step({ col: 1, min: 60 }, 'up'), { col: 1, min: 0, id: 'c' });
  assert.deepEqual(step({ col: 0, min: 0 }, 'up'), { col: 0, min: 0 });
  assert.deepEqual(step({ col: 0, min: 225 }, 'down'), { col: 0, min: 225 });
  assert.deepEqual(c.cursorStep({ col: 0, min: 0 }, 'down', [], range), { col: 0, min: 0 });
});

test('move mode steps by a quarter hour and a column, and changes the length', () => {
  const range = { start: 540, end: 600 };
  const ghost = { col: 0, start: 540, length: 30 };
  const step = (from, key) => c.moveStep(from, key, 2, range);
  assert.equal(step(ghost, 'up').start, 540);
  assert.equal(step(ghost, 'down').start, 555);
  assert.equal(step({ ...ghost, start: 585 }, 'down').start, 585);
  assert.equal(step(ghost, 'left').col, 0);
  assert.equal(step(step(ghost, 'right'), 'right').col, 1);
  assert.equal(step(ghost, 'longer').length, 45);
  assert.equal(step(step(ghost, 'shorter'), 'shorter').length, 15);
});

test('keys ask for commands, and leave the shortcuts of the browser alone', () => {
  const keys = ['d', 'W', 'r', 'l', 't', '[', ']', 'n', 'k', '/', '?', 'x'];
  assert.deepEqual(keys.map((key) => c.commandFor({ key })),
    ['day', 'week', 'rooms', 'list', 'today', 'previous', 'next', 'new', 'walkIn', 'search', 'help', null]);
  for (const held of ['ctrlKey', 'metaKey', 'altKey']) assert.equal(c.commandFor({ key: 'n', [held]: true }), null);

  assert.deepEqual(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', '+', '=', '-', 'Enter', 'Escape', 'm', 'M', 'q'].map((key) => c.gridKey(key)),
    ['up', 'down', 'left', 'right', 'longer', 'longer', 'shorter', 'open', 'cancel', 'move', 'move', null]);
  assert.deepEqual([c.gridKey('ArrowLeft', true), c.gridKey('ArrowRight', true)], ['right', 'left']);
});

const line = (id, starts_at, staff_id = 'mina', more = {}) => (
  { id, staff_id, resource_id: null, starts_at, duration: 30, status: 'pending', ...more });
const IST = 'Asia/Kolkata';
const visit = [
  line('a', '2027-03-01T04:30:00.000Z'), // 10:00
  line('b', '2027-03-01T05:00:00.000Z', 'ravi'),
  line('c', '2027-03-01T06:00:00.000Z'),
];

test('moving one line names every line, so that none is removed', () => {
  assert.deepEqual(c.visitEdit(visit, 'b', { local: '2027-03-01T11:00' }, IST),
    { lines: [{ id: 'a' }, { id: 'b', starts_at: '2027-03-01T11:00' }, { id: 'c' }] });
  assert.deepEqual(c.visitEdit(visit, 'a', { duration: 45, resourceId: 'bed' }, IST),
    { lines: [{ id: 'a', resource_id: 'bed', duration: 45 }, { id: 'b' }, { id: 'c' }] });
  assert.equal(c.visitEdit(visit, 'a', { local: '2027-03-01T10:00', staffId: 'mina', duration: 30 }, IST), null);
  assert.equal(c.visitEdit(visit, 'nothing', { duration: 45 }, IST), null);
});

test('moving the whole visit keeps the gaps, leaves begun lines and takes the dragged person\'s lines along', () => {
  const begun = [line('z', '2027-03-01T04:00:00.000Z', 'mina', { status: 'done' }), ...visit];
  assert.deepEqual(c.visitEdit(begun, 'a', { local: '2027-03-01T12:00', staffId: 'tara', wholeVisit: true }, IST), {
    lines: [
      { id: 'z' },
      { id: 'a', starts_at: '2027-03-01T12:00', staff_id: 'tara' },
      { id: 'b', starts_at: '2027-03-01T12:30' },
      { id: 'c', starts_at: '2027-03-01T13:30', staff_id: 'tara' },
    ],
  });
});

test('a move across a clock change keeps real time, and a skipped time is no move', () => {
  const night = [line('a', '2027-03-14T05:30:00.000Z'), line('b', '2027-03-14T06:00:00.000Z')]; // 00:30 and 01:00
  assert.deepEqual(c.visitEdit(night, 'a', { local: '2027-03-14T01:30', wholeVisit: true }, NY),
    { lines: [{ id: 'a', starts_at: '2027-03-14T01:30' }, { id: 'b', starts_at: '2027-03-14T03:00' }] });
  assert.equal(c.visitEdit(night, 'a', { local: '2027-03-14T02:30' }, NY), null);
});

test('undo puts an edit back, unless somebody would have to be taken off a line', () => {
  const edit = c.visitEdit(visit, 'a', { local: '2027-03-01T12:00', staffId: 'tara' }, IST);
  const back = c.undoEdit(visit, edit, IST);
  assert.deepEqual(back.lines[0], { id: 'a', starts_at: '2027-03-01T10:00', staff_id: 'mina', duration: 30 });
  assert.equal(back.lines.length, 3);
  const open = [line('a', '2027-03-01T04:30:00.000Z', null)];
  assert.equal(c.undoEdit(open, c.visitEdit(open, 'a', { staffId: 'mina' }, IST), IST), null);
  assert.equal(c.undoEdit([], edit, IST), null);
});
