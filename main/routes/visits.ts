/** The flow of a visit, under /api/appointments (docs/design/scheduler.md 4 and 6.2). */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { hasPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { onVisit } from '../services/visibility';
import { notBuilt } from './not-built';

const router = Router();
const manage = requirePermission('appointments.manage');

/** Without `appointments.manage`, one's own line only; another's does not exist for them. */
function ownLine(req: Request, res: Response, next: NextFunction): void {
  const userId = (req as AuthedRequest).user!.userId;
  if (hasPermission(userId, 'appointments.manage') || onVisit(userId, req.params.id, req.params.lineId)) next();
  else res.status(404).json({ error: 'Appointment not found' });
}

router.post('/walk-in', manage, notBuilt);
router.post('/:id/lines/:lineId/start', ownLine, notBuilt);
router.post('/:id/lines/:lineId/done', ownLine, notBuilt);
router.post('/:id/lines/:lineId/undo', manage, notBuilt);
router.post('/:id/lines', manage, notBuilt);
router.delete('/:id/lines/:lineId', manage, notBuilt);
router.post('/:id/products', manage, notBuilt);

export const visitRoutes = router;
