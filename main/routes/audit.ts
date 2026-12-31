/** The activity log (docs/design/money.md 12). Mounted behind `audit.view`; there is no way to change it. */
import { Router } from 'express';
import { notBuilt } from './not-built';

const router = Router();

router.get('/', notBuilt);
router.get('/export', notBuilt);

export const auditRoutes = router;
