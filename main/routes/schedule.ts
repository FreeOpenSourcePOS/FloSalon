/** Opening hours, shifts, leave, blocked time and resources (docs/design/scheduler.md 3.4 and 6.2). */
import { Router } from 'express';
import { requirePermission } from '../services/authorization';
import { notBuilt } from './not-built';

const router = Router();
const manage = requirePermission('schedule.manage');

router.get('/', notBuilt);
router.put('/hours', manage, notBuilt);
router.put('/staff/:id/week', manage, notBuilt);
router.put('/staff/:id/days/:date', manage, notBuilt);
for (const path of ['/blocks', '/resources']) {
  router.post(path, manage, notBuilt);
  router.put(`${path}/:id`, manage, notBuilt);
  router.delete(`${path}/:id`, manage, notBuilt);
}

export const scheduleRoutes = router;
