/** Discount limits (docs/design/money.md 12). */
import { Router } from 'express';
import { requirePermission } from '../services/authorization';
import { notBuilt } from './not-built';

const router = Router();

// Everyone may read their own limit; all limits are for `settings.manage`.
router.get('/limits', notBuilt);
router.put('/limits', requirePermission('settings.manage'), notBuilt);

export const discountRoutes = router;
