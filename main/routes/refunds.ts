/** Refunds and credit notes (docs/design/money.md 12). */
import { Router } from 'express';
import { requirePermission } from '../services/authorization';
import { notBuilt } from './not-built';

const router = Router();
const view = requirePermission('refunds.view');

router.get('/', view, notBuilt);
router.get('/refundable/:billId', view, notBuilt);
router.get('/:id', view, notBuilt);
router.post('/:id/print', view, notBuilt);
// The front desk may start one: without `refunds.create` the handler asks `approve` for a manager's PIN.
router.post('/', requirePermission('bills.manage'), notBuilt);

export const refundRoutes = router;
