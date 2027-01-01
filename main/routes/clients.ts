/** The client card and what hangs on it (docs/design/repeat-visits.md 1 and 9; shared/client-types). */
import { Router, type NextFunction, type Request, type Response } from 'express';
import { getDatabase } from '../db';
import { requirePermission, type AuthedRequest } from '../services/authorization';
import { clientAlerts, clientCard, clientVisits } from '../services/client-card';
import { saveHealth, withdrawHealth } from '../services/client-health';
import { mergeClients } from '../services/client-merge';
import { addFormula, copyFormula, editFormula, formulasOf } from '../services/formulas';
import { recordPatchTest, setPatchTestResult } from '../services/patch-tests';
import { canSeeCustomer, seesAll, withoutClient } from '../services/visibility';
import { actorId, handle } from './appointments';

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
const idOf = (req: Request) => String(req.params.id);

router.post('/merge', requirePermission('clients.merge'), handle((req) => mergeClients(req.body, actorId(req))));
router.get('/:id/card', use, client, handle((req) => clientCard(idOf(req), actorId(req))));
router.get('/:id/visits', use, client, handle((req) => clientVisits(idOf(req), actorId(req), req.query.before)));
router.get('/:id/alerts', view, client, handle((req) => clientAlerts(idOf(req), req.query)));
router.put('/:id/health', edit, client, handle((req) => saveHealth(idOf(req), req.body, actorId(req))));
router.post('/:id/health/withdraw', edit, client, handle((req) => withdrawHealth(idOf(req), actorId(req))));
router.post('/:id/patch-tests', edit, client, handle((req) => recordPatchTest(idOf(req), req.body, actorId(req)), 201));
router.put('/patch-tests/:id', edit, ownerOf('patch_tests'), handle((req) => setPatchTestResult(idOf(req), req.body, actorId(req))));
router.get('/:id/formulas', formulas, client, handle((req) => ({ formulas: formulasOf([idOf(req)]) })));
router.post('/:id/formulas', formulas, client, handle((req) => addFormula(idOf(req), req.body, actorId(req)), 201));
/** These two are used from calendar entries, which do not name the client card to everybody. */
const forReader = (req: Request, { formula }: ReturnType<typeof editFormula>) =>
  ({ formula: seesAll(actorId(req)) ? formula : withoutClient(formula) });
router.put('/formulas/:id', formulas, ownerOf('colour_formulas'), handle((req) => forReader(req, editFormula(idOf(req), req.body))));
router.post('/formulas/:id/copy', formulas, ownerOf('colour_formulas'),
  handle((req) => forReader(req, copyFormula(idOf(req), req.body, actorId(req))), 201));

export const clientRoutes = router;
