/** The service board (docs/design/scheduler.md 5.1 and 6.2): today's clients by where they are, and who is free. */
import { Router } from 'express';
import { getDatabase, getSettingValue } from '../db';
import { lineBlocks, nextClientFor, queueOrder, shiftFor, waitEstimates } from '../../shared/scheduling';
import type { ScheduleData } from '../../shared/scheduling-types';
import { scheduleData } from '../services/schedule';
import { storeContext } from '../services/store-context';
import { presentVisits, readRow, type PresentedVisit } from '../services/visit-read';
import { handle } from './appointments';

const SOON_MS = 60 * 60_000;

/** On shift with nothing booked right now, longest idle first. Processing time counts as free. */
function freeNow(data: ScheduleData, today: string, now: Date, names: Map<string, string>) {
  const at = now.getTime();
  const lines = data.visits.filter((visit) => visit.status !== 'cancelled' && visit.status !== 'no_show').flatMap((visit) => visit.lines);
  return data.staff.filter((person) => person.does_services && !person.left_on).flatMap((person) => {
    const { shift, breaks } = shiftFor(today, person.id, data);
    const on = shift.find((part) => part.start <= at && at < part.end);
    if (!on) return [];
    const work = lines.filter((line) => line.staff_id === person.id).flatMap((line) => lineBlocks(line, now).staff);
    const away = data.blocks.filter((block) => block.staff_id === person.id || block.kind === 'closed')
      .map((block) => ({ start: Date.parse(block.starts_at), end: Date.parse(block.ends_at) }));
    const busy = [...work, ...breaks, ...away];
    if (busy.some((part) => part.start <= at && at < part.end)) return [];
    const until = Math.min(...busy.filter((part) => part.start > at && part.start < on.end).map((part) => part.start));
    const client = nextClientFor(person.id, data);
    return [{
      id: person.id,
      name: person.name,
      until: Number.isFinite(until) ? new Date(until).toISOString() : null,
      next_client: (client && names.get(client.id)) || null,
      idle_since: Math.max(on.start, ...work.filter((part) => part.end <= at).map((part) => part.end)),
    }];
  }).sort((a, b) => a.idle_since - b.idle_since || a.name.localeCompare(b.name));
}

function readBoard() {
  const db = getDatabase();
  const { today } = storeContext();
  const now = new Date();
  // A service left running from an earlier day stays, so that it can be finished.
  const ids = db.prepare("SELECT id FROM appointments WHERE business_date = ? OR status = 'in_service' ORDER BY starts_at, created_at")
    .all(today) as { id: string }[];
  const visits = presentVisits(ids.map(({ id }) => readRow(id)));
  const byId = new Map(visits.map((visit) => [visit.id, visit]));

  const all = scheduleData(today, today);
  // Someone still marked as waiting from another day is not in the queue.
  const data = { ...all, visits: all.visits.filter((visit) => visit.status !== 'arrived' || byId.has(visit.id)) };
  const estimates = waitEstimates(data, now);

  const dueOf = db.prepare(`SELECT SUM(COALESCE(b.total, o.total) - COALESCE(b.paid_amount, 0)) AS due
    FROM orders o LEFT JOIN bills b ON b.order_id = o.id WHERE o.id = ?`);
  const card = (visit: PresentedVisit) => {
    const open = visit.order_ids.map((id) => ({ id, due: (dueOf.get(id) as { due: number }).due })).filter((order) => order.due > 0.004);
    return {
      ...visit,
      late: visit.source === 'booked' && ['booked', 'confirmed', 'arrived'].includes(visit.visit_status) && Date.parse(visit.starts_at) < now.getTime(),
      wait_minutes: estimates.get(visit.id) ?? null,
      amount: open.reduce((sum, order) => sum + order.due, 0),
      pay_order_id: open[0]?.id ?? null,
    };
  };

  const queue = queueOrder(data.visits).map((visit) => byId.get(visit.id)!);
  const due = visits.filter((visit) => (visit.visit_status === 'booked' || visit.visit_status === 'confirmed')
    && Date.parse(visit.starts_at) <= now.getTime() + SOON_MS);
  return {
    today,
    now: now.toISOString(),
    slip_on_start: getSettingValue('slip_on_start') === 'true',
    waiting: [...queue, ...due].map(card),
    in_service: visits.filter((visit) => visit.visit_status === 'in_service').map(card),
    ready: visits.filter((visit) => visit.stage === 'ready_to_pay' || visit.stage === 'part_paid').map(card),
    paid_count: visits.filter((visit) => visit.stage === 'paid').length,
    free: freeNow(data, today, now, new Map(visits.map((visit) => [visit.id, visit.customer_name]))),
    resources: data.resources.filter((resource) => resource.is_active).map(({ id, name, group_name }) => ({ id, name, group_name })),
  };
}

const router = Router();
router.get('/', handle(readBoard));

export const boardRoutes = router;
