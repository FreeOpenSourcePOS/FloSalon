/** Refunds and credit notes (docs/design/money.md 12). */
import { Router, type Request, type Response } from 'express';
import { buildCreditNoteJob } from '../printers/credit-note';
import { dispatchJob, getDefaultPrinter, isPrinterChosen } from '../printers/thermal';
import { requirePermission, type AuthedRequest } from '../services/authorization';
import { sendOrderError } from '../services/order-totals';
import { createRefund, getRefund, listRefunds, refundable } from '../services/refunds';
import { respond } from './printers';

const router = Router();
const view = requirePermission('refunds.view');

const answer = (work: (req: Request) => object) => (req: Request, res: Response) => {
  try {
    res.json(work(req));
  } catch (error: any) {
    sendOrderError(res, error);
  }
};

router.get('/', view, answer((req) => ({ refunds: listRefunds(req.query.bill_id) })));
router.get('/refundable/:billId', view, answer((req) => refundable(req.params.billId)));
router.get('/:id', view, answer((req) => ({ refund: getRefund(req.params.id) })));

router.post('/:id/print', view, async (req: Request, res: Response) => {
  try {
    const refund = getRefund(req.params.id);
    const printer = getDefaultPrinter();
    if (!printer) return void res.status(400).json({ error: 'No default printer configured. Add a printer in Settings.' });
    if (!(await isPrinterChosen(printer))) {
      return void res.status(400).json({ error: `Choose the installed printer for "${printer.name}" in Settings, under Printers.` });
    }
    respond(res, printer, await dispatchJob(printer, await buildCreditNoteJob(printer, refund)));
  } catch (error: any) {
    sendOrderError(res, error);
  }
});

// The front desk may start one: without `refunds.create` the service asks `approve` for a manager's PIN.
router.post('/', requirePermission('bills.manage'), answer((req) => createRefund((req as AuthedRequest).user!.userId, req.body)));

export const refundRoutes = router;
