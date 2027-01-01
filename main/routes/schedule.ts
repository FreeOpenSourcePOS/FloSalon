/** Opening hours, shifts, leave, blocked time and resources (docs/design/scheduler.md 3.4 and 6.2). */
import { Router, Request, Response } from 'express';
import { hasPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { sendOrderError } from '../services/order-totals';
import {
  createResource, getSchedule, removeBlock, removeDayChange, removeResource, saveBlock, saveDayChange,
  saveOpeningHours, saveWeek, StaleError, updateResource,
} from '../services/schedule';

const router = Router();
const manage = requirePermission('schedule.manage');
const actorId = (req: Request) => (req as AuthedRequest).user!.userId;

const handle = (work: (req: Request) => unknown, status = 200) => (req: Request, res: Response): void => {
  try {
    res.status(status).json(work(req));
  } catch (error: any) {
    if (error instanceof StaleError) res.status(409).json({ code: 'stale', error: error.message, current: error.current });
    else sendOrderError(res, error);
  }
};

router.get('/', requirePermission('appointments.use'), handle((req) =>
  getSchedule(req.query, hasPermission(actorId(req), 'appointments.manage') ? undefined : actorId(req))));

router.put('/hours', manage, handle((req) => saveOpeningHours(req.body)));
router.put('/staff/:id/week', manage, handle((req) => saveWeek(req.params.id, req.body)));
router.put('/staff/:id/days/:date', manage, handle((req) => saveDayChange(req.params.id, req.params.date, req.body)));
router.delete('/staff/:id/days/:date', manage, handle((req) => removeDayChange(req.params.id, req.params.date)));

router.post('/blocks', manage, handle((req) => saveBlock(req.body, actorId(req)), 201));
router.put('/blocks/:id', manage, handle((req) => saveBlock(req.body, actorId(req), req.params.id)));
router.delete('/blocks/:id', manage, handle((req) => removeBlock(req.params.id)));

router.post('/resources', manage, handle((req) => createResource(req.body), 201));
router.put('/resources/:id', manage, handle((req) => updateResource(req.params.id, req.body)));
router.delete('/resources/:id', manage, handle((req) => removeResource(req.params.id)));

export const scheduleRoutes = router;
