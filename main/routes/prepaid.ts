/** Packages, memberships and vouchers (docs/design/repeat-visits.md 2 to 6 and 9; shared/prepaid-types). */
import { Router, type Request, type Response } from 'express';
import { hasPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { sendOrderError } from '../services/order-totals';
import {
  adjust, cancelHolding, check, extend, giveBack, holdingEntries, holdingView, listHoldings, refundUnused, reissue, renewals,
  setPeople, voucherByCode,
} from '../services/prepaid';
import { listPlans, savePlan, saveSettings, settingsAnswer, voucherProductId } from '../services/prepaid-plans';
import { dispatchJob, getDefaultPrinter, isPrinterChosen } from '../printers/thermal';
import { buildVoucherJob, shareSlip, slipHolding } from '../printers/voucher';
import { respond } from './printers';

const router = Router();
const view = requirePermission('prepaid.view');
const use = requirePermission('prepaid.use');
const adjustment = requirePermission('prepaid.adjust');
const catalog = requirePermission('catalog.manage');

const userOf = (req: Request) => (req as AuthedRequest).user!.userId;
/** Whole voucher codes are for those who may change a voucher. */
const full = (req: Request) => hasPermission(userOf(req), 'prepaid.adjust');

const answer = (work: (req: Request) => object, status = 200) => (req: Request, res: Response) => {
  try {
    res.status(status).json(work(req));
  } catch (error: any) {
    sendOrderError(res, error);
  }
};

// The named paths come before `/:id`.
router.get('/plans', requirePermission('orders.use'), answer((req) => ({ plans: listPlans(req.query.kind), voucher_product_id: voucherProductId() })));
router.post('/plans', catalog, answer((req) => ({ plan: savePlan(userOf(req), req.body) }), 201));
router.put('/plans/:id', catalog, answer((req) => ({ plan: savePlan(userOf(req), req.body, String(req.params.id)) })));
router.get('/settings', view, answer(() => settingsAnswer()));
router.put('/settings', requirePermission('prepaid.settings'), answer((req) => saveSettings(userOf(req), req.body)));
router.get('/renewals', view, answer((req) => renewals(full(req))));
router.post('/lookup', use, answer((req) => {
  const row = voucherByCode(userOf(req), req.body?.code);
  return { holding: holdingView(row, full(req)) };
}));
router.get('/', view, answer((req) => ({ holdings: listHoldings(req.query, full(req)) })));
router.get('/:id', view, answer((req) => holdingEntries(req.params.id, full(req))));

const actions = { extend, reissue, adjust, 'give-back': giveBack };
for (const [path, action] of Object.entries(actions)) {
  router.post(`/:id/${path}`, adjustment, answer((req) => action(userOf(req), req.params.id, req.body, full(req))));
}
router.post('/:id/check', adjustment, answer((req) => check(userOf(req), req.params.id, full(req))));
router.post('/:id/cancel', requirePermission('prepaid.cancel'), answer((req) => cancelHolding(userOf(req), req.params.id, req.body, full(req))));
router.post('/:id/refund', adjustment, requirePermission('refunds.create'),
  answer((req) => refundUnused(userOf(req), req.params.id, req.body ?? {}, full(req))));
router.post('/:id/people', use, answer((req) => setPeople(req.params.id, req.body, full(req))));
// A printed voucher carries its code, so printing is not open to everyone who may print.
router.post('/:id/print', use, requirePermission('printers.print'), async (req: Request, res: Response) => {
  try {
    const held = slipHolding(req.params.id);
    const printer = getDefaultPrinter();
    if (!printer) return void res.status(400).json({ error: 'No default printer configured. Add a printer in Settings.' });
    if (!(await isPrinterChosen(printer))) {
      return void res.status(400).json({ error: `Choose the installed printer for "${printer.name}" in Settings, under Printers.` });
    }
    respond(res, printer, await dispatchJob(printer, await buildVoucherJob(printer, held, req.body?.reprint === true)));
  } catch (error: any) {
    sendOrderError(res, error);
  }
});
router.get('/:id/share', use, answer((req) => shareSlip(req.params.id)));

export const prepaidRoutes = router;
