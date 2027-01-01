/** Stock (docs/design/stock-reports-phones.md 1). Mounted for `stock.view`, writing for `stock.manage`. */
import { Router } from 'express';
import { adjustStock, listMoves, listStock } from '../services/stock';
import { cancelCount, finishCount, getCount, listCounts, setCountLine, startCount } from '../services/stock-counts';
import {
  createPurchase, createSupplier, getPurchase, listPurchases, listSuppliers, undoPurchase, updateSupplier,
} from '../services/stock-purchases';
import { actorId, handle } from './appointments';

const router = Router();

router.get('/', handle(() => listStock()));
router.get('/moves', handle((req) => listMoves(req.query)));
router.post('/adjust', handle((req) => adjustStock(req.body, actorId(req)), 201));

router.get('/suppliers', handle(() => listSuppliers()));
router.post('/suppliers', handle((req) => createSupplier(req.body), 201));
router.put('/suppliers/:id', handle((req) => updateSupplier(String(req.params.id), req.body)));

router.get('/purchases', handle((req) => listPurchases(req.query)));
router.get('/purchases/:id', handle((req) => getPurchase(String(req.params.id))));
router.post('/purchases', handle((req) => createPurchase(req.body, actorId(req)), 201));
router.post('/purchases/:id/undo', handle((req) => undoPurchase(String(req.params.id), actorId(req))));

router.get('/counts', handle(() => listCounts()));
router.get('/counts/:id', handle((req) => getCount(String(req.params.id))));
router.post('/counts', handle((req) => startCount(req.body, actorId(req)), 201));
router.put('/counts/:id/lines/:productId', handle((req) =>
  setCountLine(String(req.params.id), String(req.params.productId), req.body, actorId(req))));
router.post('/counts/:id/finish', handle((req) => finishCount(String(req.params.id), actorId(req))));
router.post('/counts/:id/cancel', handle((req) => cancelCount(String(req.params.id), actorId(req))));

export const stockRoutes = router;
