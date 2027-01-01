import { Router, Request, Response } from 'express';
import { hasPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { checkOutAppointment, listAppointments, setAppointmentStatus } from '../services/appointments';
import { OrderInputError, sendOrderError } from '../services/order-totals';
import { StaleError } from '../services/schedule';
import {
  bookAppointment, cancelSeries, changeAppointment, checkChange, checkSeries, repeatAppointment,
} from '../services/series';
import { BookingError } from '../services/visit-errors';
import { listEvents } from '../services/visit-events';
import { getVisit, readRow } from '../services/visit-read';

const router = Router();
const manage = requirePermission('appointments.manage');

export const actorId = (req: Request) => (req as AuthedRequest).user!.userId;
/** The person a request is limited to: stylists only reach their own appointments. */
export const limitedTo = (req: Request) => (hasPermission(actorId(req), 'appointments.manage') ? undefined : actorId(req));

export const handle = (work: (req: Request) => unknown, status = 200) => (req: Request, res: Response): void => {
  try {
    res.status(status).json(work(req));
  } catch (error: any) {
    if (error instanceof StaleError) res.status(409).json({ code: 'stale', error: error.message, current: error.current });
    else if (error instanceof BookingError) res.status(error.status).json({ ...error.body, error: error.message });
    else sendOrderError(res, error);
  }
};

router.get('/', handle((req) => {
  // `mine` gives anyone their own work only, as a stylist reads it: the phone page asks for it.
  const own = limitedTo(req) ?? (req.query.mine ? actorId(req) : undefined);
  const staffId = typeof req.query.staff_id === 'string' && req.query.staff_id ? req.query.staff_id : undefined;
  if (own && staffId && staffId !== own) throw new OrderInputError('Insufficient permissions', 403);
  return listAppointments(req.query, own);
}));

router.post('/', manage, handle((req) => bookAppointment(req.body, actorId(req)), 201));
router.post('/series/check', manage, handle((req) => checkSeries(req.body)));
router.put('/:id', manage, handle((req) => changeAppointment(req.params.id, req.body, actorId(req))));
router.post('/:id/repeat', manage, handle((req) => repeatAppointment(req.params.id, req.body, actorId(req)), 201));
router.post('/:id/series/cancel', manage, handle((req) => cancelSeries(req.params.id, req.body, actorId(req))));
router.patch('/:id/status', handle((req) => ({
  appointment: setAppointmentStatus(req.params.id, req.body, actorId(req), limitedTo(req)),
})));
router.post('/:id/checkout', manage, handle((req) => checkOutAppointment(req.params.id, actorId(req)), 201));
router.post('/check', manage, handle((req) => checkChange(req.body)));
router.get('/:id', manage, handle((req) => ({ appointment: getVisit(req.params.id) })));
router.get('/:id/events', manage, handle((req) => ({ events: listEvents(readRow(req.params.id).id) })));

export const appointmentRoutes = router;
