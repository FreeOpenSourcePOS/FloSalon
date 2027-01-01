/** Commission, tips and payouts (docs/design/money.md 12). */
import { Router, type Request, type Response } from 'express';
import { requireAnyPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { billTips, setItemStaff, splitTips, ticketStaff } from '../services/commission';
import { sendOrderError } from '../services/order-totals';
import { addAdjustment, cancelPayout, createPayout, payDetails, payReport, payRules, savePayRules, unpaidTips } from '../services/pay';

const router = Router();
const all = requirePermission('pay.view-all');
const manage = requirePermission('pay.manage');
const bill = requirePermission('bills.manage');

const userOf = (req: Request) => (req as AuthedRequest).user!.userId;
const handle = (action: (req: Request) => unknown) => (req: Request, res: Response) => {
  try {
    res.json(action(req));
  } catch (error: any) {
    sendOrderError(res, error);
  }
};

router.get('/', all, handle((req) => payReport(req.query)));
router.get('/mine', requirePermission('pay.own'), handle((req) => payDetails(userOf(req), req.query)));
router.get('/rules', manage, handle(() => payRules()));
router.put('/rules', manage, handle((req) => savePayRules(userOf(req), req.body ?? {})));
router.get('/orders/:orderId/staff', bill, handle((req) => ticketStaff(req.params.orderId)));
router.put('/items/:itemId/staff', bill, handle((req) => setItemStaff(req.params.itemId, userOf(req), req.body)));
router.get('/bills/:billId/tips', bill, handle((req) => billTips(req.params.billId)));
router.put('/bills/:billId/tips', bill, handle((req) => splitTips(req.params.billId, userOf(req), req.body)));
router.get('/tips', requirePermission('tips.payout'), handle(() => unpaidTips()));
router.post('/adjustments', manage, handle((req) => addAdjustment(userOf(req), req.body ?? {})));
// Without `pay.manage` the handler allows a payout of tips only.
router.post('/payouts', requireAnyPermission('pay.manage', 'tips.payout'), handle((req) => createPayout(userOf(req), req.body ?? {})));
router.post('/payouts/:id/cancel', manage, handle((req) => cancelPayout(req.params.id, userOf(req), req.body ?? {})));
router.get('/:staffId', all, handle((req) => payDetails(req.params.staffId, req.query)));

export const payRoutes = router;
