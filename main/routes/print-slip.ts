/** The service slip, under /api/print (docs/design/scheduler.md 5.3 and 6.2). */
import { Router, type Request, type Response } from 'express';
import { hasPermission, type AuthedRequest } from '../services/authorization';
import { onVisit } from '../services/visibility';
import { notBuilt } from './not-built';

const router = Router();

router.post('/service-slip/:id', (req: Request, res: Response) => {
  const userId = (req as AuthedRequest).user!.userId;
  if (!hasPermission(userId, 'appointments.manage') && !onVisit(userId, req.params.id)) {
    res.status(404).json({ error: 'Appointment not found' });
    return;
  }
  notBuilt(req, res);
});

export const printSlipRoutes = router;
