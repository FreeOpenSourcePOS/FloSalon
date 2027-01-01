/** The flow of a visit, under /api/appointments (docs/design/scheduler.md 4 and 6.2). */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { hasPermission, requirePermission } from '../services/authorization';
import { onVisit } from '../services/visibility';
import { addProducts, addServices, addWalkIn, finishService, removeService, startService, undoService } from '../services/visits';
import { actorId, handle, limitedTo } from './appointments';

const router = Router();
const manage = requirePermission('appointments.manage');

/** Without `appointments.manage`, one's own line only; another's does not exist for them. */
function ownLine(req: Request, res: Response, next: NextFunction): void {
  const userId = actorId(req);
  if (hasPermission(userId, 'appointments.manage') || onVisit(userId, req.params.id, req.params.lineId)) next();
  else res.status(404).json({ error: 'Appointment not found' });
}

router.post('/walk-in', manage, handle((req) => addWalkIn(req.body, actorId(req)), 201));
router.post('/:id/lines/:lineId/start', ownLine, handle((req) =>
  startService(req.params.id, req.params.lineId, req.body, actorId(req), limitedTo(req))));
router.post('/:id/lines/:lineId/done', ownLine, handle((req) =>
  finishService(req.params.id, req.params.lineId, actorId(req), limitedTo(req))));
router.post('/:id/lines/:lineId/undo', manage, handle((req) =>
  undoService(req.params.id, req.params.lineId, req.body, actorId(req))));
router.post('/:id/lines', manage, handle((req) => addServices(req.params.id, req.body, actorId(req))));
router.delete('/:id/lines/:lineId', manage, handle((req) =>
  removeService(req.params.id, req.params.lineId, req.body, actorId(req))));
router.post('/:id/products', manage, handle((req) => addProducts(req.params.id, req.body, actorId(req))));

export const visitRoutes = router;
