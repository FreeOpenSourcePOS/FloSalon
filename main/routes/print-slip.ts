/** The service slip, under /api/print (docs/design/scheduler.md 5.3 and 6.2). */
import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../db';
import { buildSlipJob } from '../printers/slip';
import { dispatchJob, getDefaultPrinter, isPrinterChosen } from '../printers/thermal';
import { hasPermission, type AuthedRequest } from '../services/authorization';
import { sendOrderError } from '../services/order-totals';
import { onVisit } from '../services/visibility';
import { addEvent } from '../services/visit-events';
import { getVisit } from '../services/visit-read';
import { respond } from './printers';

const router = Router();

router.post('/service-slip/:id', async (req: Request, res: Response) => {
  try {
    const userId = (req as AuthedRequest).user!.userId;
    const id = String(req.params.id);
    const limited = !hasPermission(userId, 'appointments.manage');
    if (limited && !onVisit(userId, id)) return void res.status(404).json({ error: 'Appointment not found' });
    // Without the right to manage, the slip holds one's own services only.
    const visit = getVisit(id, limited ? userId : undefined);
    const printer = getDefaultPrinter();
    if (!printer) return void res.status(400).json({ error: 'No default printer configured. Add a printer in Settings.' });
    if (!(await isPrinterChosen(printer))) {
      return void res.status(400).json({ error: `Choose the installed printer for "${printer.name}" in Settings, under Printers.` });
    }
    const copy = !!getDatabase().prepare("SELECT 1 FROM visit_events WHERE appointment_id = ? AND type = 'slip'").get(id);
    const outcome = await dispatchJob(printer, await buildSlipJob(printer, visit, copy));
    if (outcome.ok) addEvent(id, userId, 'slip');
    respond(res, printer, outcome);
  } catch (error: any) {
    sendOrderError(res, error);
  }
});

export const printSlipRoutes = router;
