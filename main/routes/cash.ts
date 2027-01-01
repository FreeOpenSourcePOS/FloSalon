/** Day opening and closing (docs/design/money.md 12). */
import { Router, type Request, type Response } from 'express';
import { buildDayReportJob } from '../printers/day-report';
import { dispatchJob, getDefaultPrinter, isPrinterChosen } from '../printers/thermal';
import { requirePermission, type AuthedRequest } from '../services/authorization';
import {
  addCategory, addMovement, closeDay, currentDay, dayView, listCategories, openDay, pastDays, reopenDay, setCategoryActive, voidMovement,
} from '../services/cash-day';
import { sendOrderError } from '../services/order-totals';
import { respond } from './printers';

const router = Router();
const day = requirePermission('cash.day');
const view = requirePermission('cash.view');
// The desk picks a category; the owner and managers decide which there are.
const setup = requirePermission('settings.manage');

const userOf = (req: Request) => (req as AuthedRequest).user!.userId;
const handle = (action: (req: Request) => unknown) => (req: Request, res: Response) => {
  try {
    res.json(action(req));
  } catch (error: any) {
    sendOrderError(res, error);
  }
};

router.get('/current', day, handle(() => currentDay()));
router.post('/open', day, handle((req) => openDay(userOf(req), req.body ?? {})));
router.post('/movements', day, handle((req) => addMovement(userOf(req), req.body ?? {})));
router.post('/movements/:id/void', day, handle((req) => voidMovement(req.params.id, userOf(req), req.body ?? {})));
router.get('/categories', day, handle(() => ({ categories: listCategories() })));
router.post('/categories', day, setup, handle((req) => addCategory(req.body ?? {})));
router.put('/categories/:id', day, setup, handle((req) => setCategoryActive(req.params.id, req.body ?? {})));
router.get('/days', view, handle(() => pastDays()));
router.get('/days/:id', view, handle((req) => dayView(req.params.id, userOf(req), req.query.revision)));
router.post('/days/:id/print', view, requirePermission('printers.print'), async (req: Request, res: Response) => {
  try {
    const { report, changes } = dayView(req.params.id, userOf(req), req.body?.revision);
    const printer = getDefaultPrinter();
    if (!printer) return void res.status(400).json({ error: 'No default printer configured. Add a printer in Settings.' });
    if (!(await isPrinterChosen(printer))) {
      return void res.status(400).json({ error: `Choose the installed printer for "${printer.name}" in Settings, under Printers.` });
    }
    respond(res, printer, await dispatchJob(printer, await buildDayReportJob(printer, report, changes)));
  } catch (error: any) {
    sendOrderError(res, error);
  }
});
router.post('/:id/close', day, handle((req) => closeDay(req.params.id, userOf(req), req.body ?? {})));
router.post('/:id/reopen', requirePermission('cash.reopen'), handle((req) => reopenDay(req.params.id, userOf(req), req.body ?? {})));

export const cashRoutes = router;
