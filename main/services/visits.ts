/**
 * The flow of a visit (docs/design/scheduler.md 4 and 4.1): walk-ins, starting and finishing services,
 * and adding or removing them on the day. What that does to the ticket is in `visit-ticket.ts`.
 */
import { randomUUID } from 'node:crypto';
import { getDatabase, getSettingValue, now, withTxn } from '../db';
import { normalizeOptionalPhone } from '../lib/phone';
import { approve } from './approval';
import { audit } from './audit';
import { patchWarnings } from './patch-tests';
import { checkVisit, freeResource, longestIdle, startLine } from '../../shared/scheduling';
import type { Clash, ScheduleData, Visit } from '../../shared/scheduling-types';
import { readCustomer, writeLines } from './appointments';
import { hasPermission } from './authorization';
import { markItem } from './order-totals';
import { cancelTicket, hasPayments, isPaid } from './orders';
import { StaleError } from './schedule';
import { storeContext } from './store-context';
import { acceptClashes, dataAround, dateOf, object, placed, text } from './visit-draft';
import { BookingError, fail } from './visit-errors';
import { addEvent } from './visit-events';
import { clientEnd, localTime, planLines, readService, readWall, termsFor, type LineInput, type StoredLine } from './visit-plan';
import { getVisit, readRow, type VisitRow } from './visit-read';
import {
  allTickets, changeVisit, linesOf, orderOfItem, putOnTicket, releaseTicket, setInService, setItemStatus, setPerson, sharedWith,
  type ProductItem,
} from './visit-ticket';

const MAX_LINES = 20;
const MAX_PRODUCTS = 50;

const factsOf = (row: VisitRow, lines: StoredLine[]): Visit & { lines: StoredLine[] } => ({
  id: row.id, customer_id: row.customer_id, status: row.status, source: row.source, token: row.token, arrived_at: row.arrived_at, lines,
});

/** The visit a request is about, still going ahead, and unchanged since the sender saw it when `body` is given. */
function openVisit(visitId: string, body?: { version?: unknown }): VisitRow {
  const row = readRow(visitId);
  if (row.status === 'cancelled' || row.status === 'no_show') fail('Book this appointment again before changing it', 409);
  if (body && body.version !== row.version) throw new StaleError(getVisit(visitId));
  return row;
}

const findLine = (lines: StoredLine[], lineId: string): StoredLine =>
  lines.find((line) => line.id === lineId) ?? fail('Service not found', 404);

function activePerson(data: ScheduleData, id: unknown): string {
  const person = data.staff.find((row) => row.id === id && !row.left_on && row.does_services);
  return person ? person.id : fail('Choose an active staff member');
}

/** A line with no time yet: it blocks nothing until it is started. */
function waitingLine(input: unknown, data: ScheduleData): StoredLine {
  const asked = object(input);
  const product = readService(asked.service_id);
  const staffId = asked.staff_id === 'any' ? null : activePerson(data, asked.staff_id);
  const { price, minutes } = termsFor(staffId, product);
  return {
    id: randomUUID(), service_id: product.id, name: product.name, price, service_minutes: minutes,
    staff_id: staffId, requested: !!staffId, resource_id: null, starts_at: null, duration: minutes,
    processing: product.processing_minutes || 0, finishing: product.finishing_minutes || 0, cleanup: product.cleanup_minutes || 0,
    status: 'pending', started_at: null, done_at: null, order_item_id: null,
  };
}

function lineList(value: unknown): any[] {
  if (!Array.isArray(value) || !value.length) return fail('At least one service is required');
  return value.length > MAX_LINES ? fail('Too many services') : value;
}

/** A client who is here now, with the day's next token. The same `client_request_id` makes one visit. */
export function addWalkIn(input: unknown, userId: string) {
  const body = object(input);
  const requestId = text(body.client_request_id, 'client_request_id', 100) ?? fail('client_request_id is required');
  const id = withTxn(() => {
    const db = getDatabase();
    const made = db.prepare('SELECT id FROM appointments WHERE client_request_id = ?').get(requestId) as { id: string } | undefined;
    if (made) return made.id;
    const customer = readCustomer({ ...body, customer_name: text(body.customer_name, 'Customer name', 200) ?? 'Walk-in' });
    const at = new Date().toISOString();
    const data = dataAround([at]);
    const lines = lineList(body.lines).map((line) => waitingLine(line, data));
    const day = storeContext().today;
    const { token } = db.prepare('SELECT COALESCE(MAX(token), 0) + 1 AS token FROM appointments WHERE business_date = ?')
      .get(day) as { token: number };
    const visitId = randomUUID();
    const minutes = lines.reduce((sum, line) => sum + line.duration + line.processing + line.finishing, 0);
    db.prepare(`INSERT INTO appointments (id, customer_id, customer_name, customer_phone, starts_at, duration_minutes, business_date,
        status, source, token, arrived_at, notes, client_request_id, created_by, created_at, updated_at)
      VALUES (@visitId, @customer_id, @customer_name, @customer_phone, @at, @minutes, @day,
        'arrived', 'walk_in', @token, @at, @notes, @requestId, @userId, @now, @now)`).run({
      visitId, ...customer, at, minutes: Math.min(1440, Math.max(1, minutes)), day, token,
      notes: text(body.notes, 'Notes', 2000), requestId, userId, now: now(),
    });
    writeLines(visitId, lines, []);
    addEvent(visitId, userId, 'created');
    return visitId;
  });
  return { appointment: getVisit(id) };
}

/** The resource to start on: the chosen one, else the line's own while free, else any free one of the group. */
function startResource(
  visit: Visit, line: StoredLine, chosen: unknown, group: string | null, data: ScheduleData, at: Date,
): string | null {
  if (typeof chosen === 'string' && chosen && chosen !== 'any') {
    const found = data.resources.find((row) => row.id === chosen && (row.group_name === group || row.id === line.resource_id));
    return found ? found.id : fail('Choose a room, chair or machine of this service');
  }
  if (!group) return line.resource_id;
  const own = { ...data, resources: data.resources.filter((row) => row.id === line.resource_id) };
  const fromNow = { ...visit, lines: visit.lines.map((other) => (other.id === line.id ? { ...other, starts_at: at.toISOString() } : other)) };
  // With none free one is still proposed, so that the clash shows.
  return freeResource(fromNow, line.id, group, own, at) ?? freeResource(fromNow, line.id, group, data, at)
    ?? line.resource_id ?? data.resources.find((row) => row.group_name === group && row.is_active)?.id ?? null;
}

/** The card a visit starts for: its own, else the one its phone number will bring to the ticket. */
function cardOf(row: VisitRow): string | null {
  if (row.customer_id) return row.customer_id;
  const phone = normalizeOptionalPhone(row.customer_phone, getSettingValue('country') || '').e164;
  const known = phone ? getDatabase().prepare('SELECT id FROM customers WHERE phone = ?').get(phone) as { id: string } | undefined : undefined;
  return known?.id ?? null;
}

/**
 * A service whose category needs a patch test starts only with one that holds, or with a reason to skip it;
 * after a reaction a manager or owner has to agree.
 */
function checkPatchTest(row: VisitRow, serviceId: string, input: unknown, userId: string): void {
  const category = getDatabase().prepare(`SELECT c.name FROM products p JOIN categories c ON c.id = p.category_id
    WHERE p.id = ? AND c.deleted_at IS NULL AND c.patch_test_valid_days > 0`).get(serviceId) as { name: string } | undefined;
  if (!category) return;
  const card = cardOf(row);
  const warnings = card ? patchWarnings(card, [serviceId]) : [];
  if (card && !warnings.length) return;
  const skip = object(input);
  const reason = text(skip.reason, 'Reason', 200);
  if (!reason) {
    throw new BookingError({ code: 'patch_test', warnings, no_client: !card }, card
      ? 'This service needs a patch test'
      : 'No client card, so no patch test can be checked');
  }
  const approvedBy = warnings.some((warning) => warning.state === 'reaction')
    ? approve(userId, { permission: 'health.override' }, skip.approval)
    : null;
  audit({
    userId, action: 'patch_test.skipped', entity: 'appointment', entityId: row.id, reason, approvedBy,
    after: { category: category.name },
  });
}

const clashKey = (clash: Clash) => `${clash.type} ${clash.with}`;

/**
 * Starts a service: it needs a person and, for some, a resource. A late start moves the later services of
 * this visit along. `ownStaffId` is someone starting their own, who cannot book over a clash.
 */
export function startService(visitId: string, lineId: string, input: unknown, userId: string, ownStaffId?: string) {
  const body = object(input);
  withTxn(() => {
    const lines = linesOf(visitId);
    const line = findLine(lines, lineId);
    if (line.status !== 'pending') return;
    const row = openVisit(visitId);
    const at = new Date();
    const data = dataAround([at.toISOString(), line.starts_at]);
    const visit = factsOf(row, lines);
    const staffId: string | null = typeof body.staff_id === 'string' && body.staff_id && body.staff_id !== 'any'
      ? body.staff_id : line.staff_id;
    if (ownStaffId && staffId !== ownStaffId) fail('Insufficient permissions', 403);
    if (!staffId) {
      const free_people = longestIdle(visit, lineId, data, at).map(({ id, name }) => ({ id, name }));
      throw new BookingError({ code: 'needs_person', free_people }, 'Choose who does this service');
    }
    const product = getDatabase().prepare('SELECT * FROM products WHERE id = ?').get(line.service_id) as any;
    const target: StoredLine = { ...line, staff_id: staffId, requested: line.requested && line.staff_id === staffId };
    // A walk-in for anyone has no agreed price until someone takes it.
    if (row.source === 'walk_in' && !line.staff_id && line.order_item_id === null) {
      const { price, minutes } = termsFor(staffId, product);
      Object.assign(target, { price, service_minutes: minutes, duration: minutes });
    }
    target.resource_id = startResource(visit, line, body.resource_id, product?.resource_group || null, data, at);
    const started = startLine(lines.map((other) => (other.id === lineId ? target : other)), lineId, at) as StoredLine[];

    // What was booked over before does not have to be accepted again.
    const clashesOf = (all: StoredLine[]) => checkVisit({ ...visit, lines: all }, data, at).clashes.filter((clash) => clash.line === lineId);
    const unchanged = line.starts_at && target.staff_id === line.staff_id && target.resource_id === line.resource_id;
    const known = new Set(unchanged ? clashesOf(lines).map(clashKey) : []);
    const clashes = clashesOf(started).filter((clash) => !known.has(clashKey(clash)));
    const accepted = acceptClashes(ownStaffId ? {} : body, placed(clashes, lines), userId);
    checkPatchTest(row, line.service_id, body.patch_test, userId);

    // Where times were, so that an undo can put them back.
    const moved = started.flatMap((after, index) => (after.starts_at === lines[index].starts_at
      ? [] : [[after.id, lines[index].starts_at, after.starts_at]]));
    changeVisit(visitId, userId, 'status', () => {
      const next = started.find((other) => other.id === lineId)!;
      const db = getDatabase();
      db.prepare(`UPDATE appointment_services SET status = 'in_progress', started_at = @started_at, staff_id = @staff_id,
          requested = @requested, resource_id = @resource_id, price = @price, service_minutes = @service_minutes, duration = @duration
        WHERE id = @id`).run({
        id: lineId, started_at: next.started_at, staff_id: staffId, requested: next.requested ? 1 : 0,
        resource_id: next.resource_id, price: next.price, service_minutes: next.service_minutes, duration: next.duration,
      });
      const retime = db.prepare('UPDATE appointment_services SET starts_at = ? WHERE id = ?');
      for (const [id, , to] of moved) retime.run(to, id);
      if (line.order_item_id !== null && line.staff_id !== staffId) setPerson(line.order_item_id, staffId);
      putOnTicket(visitId, userId);
      const itemId = findLine(linesOf(visitId), lineId).order_item_id;
      setItemStatus(itemId, 'in-service');
      setInService(orderOfItem(itemId));
      return { action: 'start', line_id: lineId, moved };
    });
    if (accepted) addEvent(visitId, userId, accepted.type, { reason: accepted.reason, data: accepted.data });
  });
  return { appointment: getVisit(visitId, ownStaffId) };
}

export function finishService(visitId: string, lineId: string, userId: string, ownStaffId?: string) {
  withTxn(() => {
    const line = findLine(linesOf(visitId), lineId);
    if (line.status === 'done') return;
    openVisit(visitId);
    if (line.status !== 'in_progress') fail('Start this service first', 409);
    changeVisit(visitId, userId, 'status', () => {
      getDatabase().prepare("UPDATE appointment_services SET status = 'done', done_at = ? WHERE id = ?")
        .run(new Date().toISOString(), lineId);
      setItemStatus(line.order_item_id, 'served');
      return { action: 'done', line_id: lineId };
    });
  });
  return { appointment: getVisit(visitId, ownStaffId) };
}

/** Takes back the last step of a service: finished to running, or running to waiting. */
export function undoService(visitId: string, lineId: string, input: unknown, userId: string) {
  withTxn(() => {
    const row = openVisit(visitId, object(input));
    const lines = linesOf(visitId);
    const line = findLine(lines, lineId);
    if (line.status === 'pending') fail('There is nothing to undo', 409);
    const orderId = orderOfItem(line.order_item_id);
    if (orderId !== undefined && (isPaid(orderId) || (row.status === 'done' && hasPayments(orderId)))) {
      fail('A paid appointment cannot be changed', 409);
    }
    const running = line.status === 'done' && !!line.started_at;
    const onlyOne = lines.every((other) => other.id === lineId || other.status === 'pending');
    if (!running && onlyOne && line.started_at && dateOf(line.started_at, dataAround([])) !== storeContext().today) {
      fail('This can only be undone on the same day', 409);
    }
    changeVisit(visitId, userId, 'status', () => {
      const db = getDatabase();
      db.prepare('UPDATE appointment_services SET status = ?, started_at = ?, done_at = NULL WHERE id = ?')
        .run(running ? 'in_progress' : 'pending', running ? line.started_at : null, lineId);
      if (!running) {
        const start = db.prepare(`SELECT data FROM visit_events WHERE appointment_id = ? AND json_extract(data, '$.action') = 'start'
          AND json_extract(data, '$.line_id') = ? ORDER BY rowid DESC LIMIT 1`).get(visitId, lineId) as { data: string } | undefined;
        const back = db.prepare("UPDATE appointment_services SET starts_at = ? WHERE id = ? AND starts_at = ? AND status = 'pending'");
        for (const [id, from, to] of start ? JSON.parse(start.data).moved : []) back.run(from, id, to);
      }
      setItemStatus(line.order_item_id, running ? 'in-service' : 'pending');
      // With nothing begun any more, the ticket is not in service either.
      if (orderId !== undefined) {
        db.prepare(`UPDATE orders SET status = 'pending', in_service_at = NULL, updated_at = @at WHERE id = @id AND status = 'in-service'
          AND NOT EXISTS (SELECT 1 FROM appointment_services l JOIN order_items i ON i.id = l.order_item_id
            WHERE i.order_id = @id AND l.started_at IS NOT NULL)`).run({ id: orderId, at: now() });
      }
      return { action: 'undo', line_id: lineId };
    });
  });
  return { appointment: getVisit(visitId) };
}

/**
 * The visit's lines with the asked ones after them. A walk-in's new services wait without a time; others
 * follow the last one, or begin now when the visit is under way and that has passed.
 */
function withNewLines(row: VisitRow, saved: StoredLine[], inputs: any[], data: ScheduleData, at: Date) {
  if (row.source === 'walk_in' && inputs.every((input) => !input?.starts_at && !input?.after_previous)) {
    return { lines: [...saved, ...inputs.map((input) => waitingLine(input, data))], nobody: [] as number[] };
  }
  const asked: LineInput[] = inputs.map((input) => {
    const { service_id, staff_id, starts_at, after_previous } = object(input);
    return { service_id, staff_id, starts_at, after_previous };
  });
  const underWay = row.status === 'arrived' || row.status === 'in_service' || row.status === 'done';
  const ends = saved.flatMap((line) => (line.starts_at ? [clientEnd(line)] : []));
  if (underWay && asked[0].starts_at === undefined && ends.length && Math.max(...ends) < at.getTime()) {
    asked[0].starts_at = localTime(at.toISOString(), data.timezone);
  }
  const { lines, nobody } = planLines({
    visit: factsOf(row, saved), inputs: [...saved.map((line) => ({ id: line.id })), ...asked], saved,
    startsAt: underWay ? at.toISOString() : null, data, now: at,
  });
  // Work added to a finished visit is still to be done.
  const added = lines.slice(saved.length).map((line) => ({ ...line, status: 'pending' as const, done_at: null }));
  return { lines: [...saved, ...added], nobody: nobody.map((index) => index - saved.length) };
}

export function addServices(visitId: string, input: unknown, userId: string) {
  const body = object(input);
  withTxn(() => {
    const row = openVisit(visitId, body);
    const saved = linesOf(visitId);
    const inputs = lineList(body.lines);
    if (saved.length + inputs.length > MAX_LINES) fail('Too many services');
    const at = new Date();
    const timezone = storeContext().timezone;
    const starts = inputs.flatMap((line, index) => (line?.starts_at ? [readWall(line.starts_at, undefined, timezone, index)] : []));
    const data = dataAround([at.toISOString(), ...starts, ...saved.map((line) => line.starts_at)]);
    const { lines, nobody } = withNewLines(row, saved, inputs, data, at);
    const added = lines.slice(saved.length);
    if (nobody.length) {
      throw new BookingError({ code: 'nobody_free', line: nobody[0] }, `Nobody is free for ${added[nobody[0]].name} at this time`);
    }
    const clashes = checkVisit(factsOf(row, lines), data, at).clashes.filter((clash) => added.some((line) => line.id === clash.line));
    const accepted = acceptClashes(body, placed(clashes, added), userId);
    changeVisit(visitId, userId, 'changed', () => {
      writeLines(visitId, lines, saved);
      if (allTickets(sharedWith(row)).length) putOnTicket(visitId, userId);
      return { action: 'add' };
    });
    if (accepted) addEvent(visitId, userId, accepted.type, { reason: accepted.reason, data: accepted.data });
  });
  return { appointment: getVisit(visitId) };
}

export function removeService(visitId: string, lineId: string, input: unknown, userId: string) {
  const body = object(input);
  const reason = text(body.reason, 'Reason', 200) ?? fail('A reason is required');
  withTxn(() => {
    openVisit(visitId, body);
    const line = findLine(linesOf(visitId), lineId);
    if (line.status !== 'pending' && !hasPermission(userId, 'orders.item.cancel')) {
      fail('Only an owner or manager can remove a service that has started', 403);
    }
    const orderId = orderOfItem(line.order_item_id);
    if (orderId !== undefined && isPaid(orderId)) fail('A paid service cannot be removed', 409);
    changeVisit(visitId, userId, 'changed', () => {
      const db = getDatabase();
      db.prepare("UPDATE appointment_services SET status = 'removed' WHERE id = ?").run(lineId);
      if (orderId !== undefined) {
        markItem(orderId, line.order_item_id!, true, userId);
        // A ticket with nothing left on it is not kept open.
        if (!db.prepare("SELECT 1 FROM order_items WHERE order_id = ? AND status != 'cancelled'").get(orderId) && !hasPayments(orderId)) {
          cancelTicket(orderId, userId, reason, now());
          releaseTicket(orderId);
        }
      }
      return { action: 'remove', line_id: lineId };
    }, reason);
  });
  return { appointment: getVisit(visitId) };
}

export function addProducts(visitId: string, input: unknown, userId: string) {
  const body = object(input);
  withTxn(() => {
    openVisit(visitId, body);
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > MAX_PRODUCTS) fail('Choose at least one product');
    const data = dataAround([]);
    const retail = getDatabase().prepare("SELECT 1 FROM products WHERE id = ? AND kind = 'retail' AND is_active = 1 AND deleted_at IS NULL");
    const items: ProductItem[] = body.items.map((raw: unknown) => {
      const { product_id, quantity, performed_by_user_id: by } = object(raw);
      if (typeof product_id !== 'string' || !retail.get(product_id)) fail('Product not found');
      return { product_id, quantity, performed_by_user_id: by ? activePerson(data, by) : null };
    });
    changeVisit(visitId, userId, 'changed', () => ({ action: 'products', items: putOnTicket(visitId, userId, items).productItems }));
  });
  return { appointment: getVisit(visitId) };
}
