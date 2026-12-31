/** Commission, tips and payouts (docs/design/money.md 12). */
import { Router } from 'express';
import { requireAnyPermission, requirePermission } from '../services/authorization';
import { notBuilt } from './not-built';

const router = Router();
const all = requirePermission('pay.view-all');
const manage = requirePermission('pay.manage');

router.get('/', all, notBuilt);
router.get('/mine', requirePermission('pay.own'), notBuilt);
router.get('/rules', manage, notBuilt);
router.put('/rules', manage, notBuilt);
router.put('/items/:itemId/staff', requirePermission('bills.manage'), notBuilt);
router.post('/adjustments', manage, notBuilt);
// Without `pay.manage` the handler allows a payout of tips only.
router.post('/payouts', requireAnyPermission('pay.manage', 'tips.payout'), notBuilt);
router.post('/payouts/:id/cancel', manage, notBuilt);
router.get('/:staffId', all, notBuilt);

export const payRoutes = router;
