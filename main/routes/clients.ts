/** The client card and what hangs on it (docs/design/repeat-visits.md 1 and 9; shared/client-types). */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { getDatabase } from '../db';
import { requirePermission, type AuthedRequest } from '../services/authorization';
import { canSeeCustomer } from '../services/visibility';
import { notBuilt } from './not-built';

const router = Router();

/** A stylist or assistant reaches only their own clients: for them any other does not exist. */
const visible = (customerOf: (id: string) => unknown) => (req: Request, res: Response, next: NextFunction): void => {
  if (canSeeCustomer((req as AuthedRequest).user!.userId, customerOf(String(req.params.id)))) next();
  else res.status(404).json({ error: 'Customer not found' });
};
const client = visible((id) => id);
const ownerOf = (table: 'patch_tests' | 'colour_formulas') => visible((id) =>
  (getDatabase().prepare(`SELECT customer_id FROM ${table} WHERE id = ?`).get(id) as { customer_id: string } | undefined)?.customer_id);

const use = requirePermission('customers.use');
const view = requirePermission('health.view');
const edit = requirePermission('health.edit');
const formulas = requirePermission('appointments.use');

router.post('/merge', requirePermission('clients.merge'), notBuilt);
router.get('/:id/card', use, client, notBuilt);
router.get('/:id/visits', use, client, notBuilt);
router.get('/:id/alerts', view, client, notBuilt);
router.put('/:id/health', edit, client, notBuilt);
router.post('/:id/health/withdraw', edit, client, notBuilt);
router.post('/:id/patch-tests', edit, client, notBuilt);
router.put('/patch-tests/:id', edit, ownerOf('patch_tests'), notBuilt);
router.get('/:id/formulas', formulas, client, notBuilt);
router.post('/:id/formulas', formulas, client, notBuilt);
router.put('/formulas/:id', formulas, ownerOf('colour_formulas'), notBuilt);

export const clientRoutes = router;
