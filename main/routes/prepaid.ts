/** Packages, memberships and vouchers (docs/design/repeat-visits.md 2 to 6 and 9; shared/prepaid-types). */
import { Router } from 'express';
import { requirePermission } from '../services/authorization';
import { notBuilt } from './not-built';

const router = Router();
const view = requirePermission('prepaid.view');
const use = requirePermission('prepaid.use');
const adjust = requirePermission('prepaid.adjust');
const catalog = requirePermission('catalog.manage');

// The named paths come before `/:id`.
router.get('/plans', requirePermission('orders.use'), notBuilt);
router.post('/plans', catalog, notBuilt);
router.put('/plans/:id', catalog, notBuilt);
router.get('/settings', view, notBuilt);
router.put('/settings', requirePermission('prepaid.settings'), notBuilt);
router.get('/renewals', view, notBuilt);
router.post('/lookup', use, notBuilt);
router.get('/', view, notBuilt);
router.get('/:id', view, notBuilt);
for (const action of ['extend', 'reissue', 'adjust', 'give-back', 'check']) router.post(`/:id/${action}`, adjust, notBuilt);
router.post('/:id/cancel', requirePermission('prepaid.cancel'), notBuilt);
router.post('/:id/refund', adjust, requirePermission('refunds.create'), notBuilt);
router.post('/:id/people', use, notBuilt);
// A printed voucher carries its code, so printing is not open to everyone who may print.
router.post('/:id/print', use, requirePermission('printers.print'), notBuilt);
router.get('/:id/share', use, notBuilt);

export const prepaidRoutes = router;
