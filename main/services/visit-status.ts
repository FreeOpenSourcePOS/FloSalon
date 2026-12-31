/** Status changes of a visit (docs/design/scheduler.md 3.6). Starting and finishing lines are not here. */
import { getDatabase, now, withTxn } from '../db';
import { checkVisit, statusRefusal, type StatusRefusal } from '../../shared/scheduling';
import { CANCEL_REASONS, VISIT_STATUSES, type CancelReason, type VisitStatus } from '../../shared/scheduling-types';
import { StaleError } from './schedule';
import { acceptClashes, dataAround, object, placed, text } from './visit-draft';
import { fail } from './visit-errors';
import { addEvent, snapshot } from './visit-events';
import { getVisit, readLines, readRow } from './visit-read';
import { hasPayments } from './orders';
import { allTickets, dropFromTicket } from './visit-ticket';
import { onVisit } from './visibility';

const REFUSALS: Record<StatusRefusal, [string, number]> = {
  not_allowed: ['This status cannot be set now', 409],
  permission: ['Insufficient permissions', 403],
  before_start: ['An appointment can be marked as a no-show only after its start time', 409],
  no_started_line: ['No service has started yet', 409],
  lines_open: ['Some services are not finished', 409],
  lines_started: ['A service has already started', 409],
  another_day: ['This can only be undone on the same day', 409],
  paid: ['A paid appointment cannot be changed', 409],
  reason_required: ['A reason is required', 400],
  note_required: ['A note is required for this reason', 400],
};

/**
 * `ownStaffId` limits the change to marking their own client as arrived. The old screen sends the status
 * alone: it has no reasons to choose, and its "completed" can be undone back to arrived.
 */
export function setAppointmentStatus(id: string, input: unknown, userId: string, ownStaffId?: string) {
  const body = object(input);
  const oldShape = body.version === undefined;
  const to = (body.status === 'completed' ? 'done' : body.status) as VisitStatus;
  if (!VISIT_STATUSES.includes(to)) fail(`Invalid status. Use: ${VISIT_STATUSES.join(', ')}`);
  const reason = (body.reason || null) as CancelReason | null;
  if (reason && !CANCEL_REASONS.includes(reason)) fail(`Invalid reason. Use: ${CANCEL_REASONS.join(', ')}`);
  const note = text(body.note, 'Note', 500);

  withTxn(() => {
    const row = readRow(id);
    if (ownStaffId !== undefined) {
      if (!onVisit(ownStaffId, id)) fail('Appointment not found', 404);
      if (to !== 'arrived') fail('Insufficient permissions', 403);
    }
    if (row.status === to) return;
    if (!oldShape && body.version !== row.version) throw new StaleError(getVisit(id, ownStaffId));

    const lines = readLines([id]).get(id)!;
    const data = dataAround([row.starts_at, ...lines.map((line) => line.starts_at)]);
    const visit = { id, customer_id: row.customer_id, status: row.status, source: row.source, token: row.token, arrived_at: row.arrived_at, lines };
    const actor = { can_manage: ownStaffId === undefined, staff_id: ownStaffId ?? null };
    const at = new Date();
    const refusalOf = (from: VisitStatus, target: VisitStatus) => statusRefusal({ ...visit, status: from }, {
      to: target, actor, now: at,
      cancelReason: reason ?? (oldShape ? 'other' : null),
      note: note ?? (oldShape ? '-' : null),
      paid: allTickets([id]).some(hasPayments),
    }, data);
    // The old screen's undo of "completed": reopen, then undo, both as the status table allows.
    const undo = oldShape && row.status === 'done' && to === 'arrived' && lines.every((line) => !line.started_at);
    if (undo) visit.lines = lines.map((line) => ({ ...line, status: 'pending' as const }));
    const refusal = undo ? refusalOf('done', 'in_service') ?? refusalOf('in_service', 'arrived') : refusalOf(row.status, to);
    if (refusal) fail(...REFUSALS[refusal]);

    // "Book again" takes the time back, so it is checked like a new booking.
    const again = row.status === 'cancelled' || row.status === 'no_show';
    const accepted = again
      ? acceptClashes(body, placed(checkVisit({ ...visit, status: to }, data, at).clashes, lines), userId, oldShape)
      : null;

    const db = getDatabase();
    const before = snapshot(id);
    const stamp = now();
    // Their services leave the ticket with them.
    if (to === 'cancelled' || to === 'no_show') dropFromTicket(id);
    db.prepare(`UPDATE appointments SET status = @to,
        arrived_at = CASE @to WHEN 'arrived' THEN COALESCE(arrived_at, @stamp) WHEN 'booked' THEN NULL ELSE arrived_at END,
        cancel_reason = CASE @to WHEN 'cancelled' THEN @reason WHEN 'booked' THEN NULL ELSE cancel_reason END,
        version = version + 1, updated_at = @stamp WHERE id = @id`).run({ to, stamp, reason, id });
    if (to === 'done') {
      db.prepare("UPDATE appointment_services SET status = 'done', done_at = COALESCE(done_at, ?) WHERE appointment_id = ? AND status != 'removed'")
        .run(at.toISOString(), id);
    } else if (row.status === 'done') {
      db.prepare(`UPDATE appointment_services SET status = 'pending', done_at = NULL
        WHERE appointment_id = ? AND status = 'done' AND started_at IS NULL`).run(id);
    }
    addEvent(id, userId, 'status', { reason: reason ?? note, data: { note, before, after: snapshot(id) } });
    if (accepted) addEvent(id, userId, accepted.type, { reason: accepted.reason, data: accepted.data });
  });
  return getVisit(id, ownStaffId);
}
