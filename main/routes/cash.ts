/** Day opening and closing (docs/design/money.md 12). */
import { Router } from 'express';
import { requirePermission } from '../services/authorization';
import { notBuilt } from './not-built';

const router = Router();
const day = requirePermission('cash.day');
const view = requirePermission('cash.view');

router.get('/current', day, notBuilt);
router.post('/open', day, notBuilt);
router.post('/movements', day, notBuilt);
router.post('/movements/:id/void', day, notBuilt);
router.get('/categories', day, notBuilt);
router.post('/categories', day, notBuilt);
router.put('/categories/:id', day, notBuilt);
router.get('/days', view, notBuilt);
router.get('/days/:id', view, notBuilt);
router.post('/days/:id/print', view, notBuilt);
router.post('/:id/close', day, notBuilt);
router.post('/:id/reopen', requirePermission('cash.reopen'), notBuilt);

export const cashRoutes = router;
