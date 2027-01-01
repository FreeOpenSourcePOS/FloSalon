import { Router, Request, Response } from 'express';
import { getDatabase, now, parseItemJson } from '../db';
import { requirePermission, type AuthedRequest } from '../services/authorization';
import { sendOrderError, setItemCancelled } from '../services/order-totals';
import { isPaid } from '../services/orders';
import { canSeeOrder } from '../services/visibility';

const router = Router();

router.patch('/:id/status', (req: Request, res: Response) => {
  try {
    const { status } = req.body;
    const validStatuses = ['pending', 'in-service', 'served'];
    if (!status || !validStatuses.includes(status)) {
      return res.status(400).json({ error: `Valid status required: ${validStatuses.join(', ')}` });
    }

    const db = getDatabase();
    const item = db.prepare('SELECT * FROM order_items WHERE id = ?').get(req.params.id) as any;
    if (!item || !canSeeOrder((req as AuthedRequest).user!.userId, item.order_id)) return res.status(404).json({ error: 'Order item not found' });
    // Restoring re-totals the order and needs a permission.
    if (item.status === 'cancelled') return res.status(409).json({ error: 'This item is cancelled. Restore it first.' });

    if (isPaid(item.order_id)) return res.status(409).json({ error: 'This order is paid' });

    db.prepare('UPDATE order_items SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), req.params.id);

    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(item.order_id) as any;
    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(item.order_id).map(parseItemJson);

    res.json({ order: { ...order, items } });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

for (const action of ['cancel', 'restore'] as const) {
  router.patch(`/:orderId/items/:itemId/${action}`, requirePermission('orders.item.cancel'), (req: Request, res: Response) => {
    try {
      const userId = (req as AuthedRequest).user!.userId;
      res.json({ order: setItemCancelled(req.params.orderId, req.params.itemId, action === 'cancel', userId, req.body?.approval) });
    } catch (error: any) {
      sendOrderError(res, error);
    }
  });
}

export const orderItemRoutes = router;
