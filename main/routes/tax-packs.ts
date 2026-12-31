import { Router, type Request, type Response } from 'express';
import { requireAnyPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { activatePack, checkForUpdates, deactivatePack, describeTaxPacks, saveManualPack, TaxPackError } from '../services/tax-packs';

const router = Router();
const manage = requirePermission('tax.manage');

function handle(action: (req: Request) => unknown) {
  return async (req: Request, res: Response) => {
    try {
      res.json(await action(req));
    } catch (error: any) {
      if (error instanceof TaxPackError) {
        return res.status(error.status).json({ error: error.message, code: error.code, details: error.details });
      }
      console.error('[Tax] Tax pack request failed:', error);
      res.status(500).json({ error: error.message });
    }
  };
}

const userId = (req: Request) => (req as AuthedRequest).user!.userId;

// The tax tab and the product editor read this.
router.get('/', requireAnyPermission('tax.manage', 'catalog.manage'), handle(describeTaxPacks));

router.post('/activate', manage, handle((req) => {
  activatePack(req.body ?? {}, userId(req));
  return describeTaxPacks();
}));

router.post('/deactivate', manage, handle(() => {
  deactivatePack();
  return describeTaxPacks();
}));

router.put('/manual', manage, handle((req) => {
  saveManualPack(req.body, userId(req));
  return describeTaxPacks();
}));

router.post('/check-updates', manage, handle(() => checkForUpdates()));

export const taxPackRoutes = router;
