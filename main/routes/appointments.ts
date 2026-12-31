import { Router, Request, Response } from 'express';
import { hasPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { checkOutAppointment, listAppointments, saveAppointment, setAppointmentStatus } from '../services/appointments';
import { OrderInputError, sendOrderError } from '../services/order-totals';
import { notBuilt } from './not-built';

const router = Router();
const manage = requirePermission('appointments.manage');

const actorId = (req: Request) => (req as AuthedRequest).user!.userId;
/** The person a request is limited to: stylists only reach their own appointments. */
const limitedTo = (req: Request) => (hasPermission(actorId(req), 'appointments.manage') ? undefined : actorId(req));

const handle = (work: (req: Request) => unknown, status = 200) => (req: Request, res: Response): void => {
  try {
    res.status(status).json(work(req));
  } catch (error: any) {
    sendOrderError(res, error);
  }
};

router.get('/', handle((req) => {
  const own = limitedTo(req);
  const staffId = typeof req.query.staff_id === 'string' && req.query.staff_id ? req.query.staff_id : undefined;
  if (own && staffId && staffId !== own) throw new OrderInputError('Insufficient permissions', 403);
  return listAppointments(req.query, own ?? staffId);
}));

router.post('/', manage, handle((req) => ({ appointment: saveAppointment(req.body, actorId(req)) }), 201));
router.put('/:id', manage, handle((req) => ({ appointment: saveAppointment(req.body, actorId(req), req.params.id) })));
router.patch('/:id/status', handle((req) => ({ appointment: setAppointmentStatus(req.params.id, req.body?.status, limitedTo(req)) })));
router.post('/:id/checkout', manage, handle((req) => checkOutAppointment(req.params.id, actorId(req)), 201));

router.post('/check', manage, notBuilt);
router.get('/:id/events', manage, notBuilt);

export const appointmentRoutes = router;
