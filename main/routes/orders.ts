import { Router, Request, Response } from 'express';
import { getDatabase, now, parseItemJson, withTxn } from '../db';
import { hasPermission, type AuthedRequest } from '../services/authorization';
import { returnStock, recalculateOrder, insertOrderItems, sendOrderError } from '../services/order-totals';
import { createOrder } from '../services/orders';
import { todayBounds } from '../services/store-context';
import { billFor, canSeeOrder, customerFor, ownOrder, seesAll } from '../services/visibility';

const router = Router();

function withItems(order: any) {
  const items = getDatabase().prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id).map(parseItemJson);
  return { ...order, items };
}

const userOf = (req: Request) => (req as AuthedRequest).user!.userId;

// Every route naming a ticket: someone else's does not exist for a stylist.
router.param('id', (req, res, next, id) => {
  if (canSeeOrder(userOf(req), id)) next();
  else res.status(404).json({ error: 'Order not found' });
});

router.get('/', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const userId = userOf(req);
    let query = 'SELECT * FROM orders WHERE 1=1';
    const params: any[] = [];

    if (!seesAll(userId)) { query += ` AND ${ownOrder()}`; params.push(userId, userId, userId); }

    if (req.query.status) { query += ' AND status = ?'; params.push(req.query.status); }
    if (req.query.today && req.query.today !== '0' && req.query.today !== 'false') {
      query += ' AND datetime(created_at) >= ? AND datetime(created_at) < ?';
      params.push(...todayBounds());
    }
    if (req.query.customer_id) { query += ' AND customer_id = ?'; params.push(req.query.customer_id); }
    if (req.query.stylist_id) { query += ' AND stylist_id = ?'; params.push(req.query.stylist_id); }

    query += ' ORDER BY created_at DESC';
    if (req.query.per_page) query += ` LIMIT ${parseInt(req.query.per_page as string)}`;

    const orders = db.prepare(query).all(...params);
    const ordersWithRelations = orders.map((order: any) => {
      const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id).map(parseItemJson);
      const customer = order.customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(order.customer_id) : null;
      const stylist = order.stylist_id ? db.prepare('SELECT id, name, role FROM users WHERE id = ?').get(order.stylist_id) : null;
      const bill = db.prepare('SELECT * FROM bills WHERE order_id = ?').get(order.id) as any;
      return { ...order, items, customer: customerFor(userId, customer), stylist, bill: billFor(userId, bill) };
    });

    res.json({ orders: ordersWithRelations });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(req.params.id).map(parseItemJson);
    const customer = (order as any).customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get((order as any).customer_id) : null;
    const stylist = (order as any).stylist_id ? db.prepare('SELECT id, name, role FROM users WHERE id = ?').get((order as any).stylist_id) : null;
    const bill = db.prepare('SELECT * FROM bills WHERE order_id = ?').get(req.params.id);

    res.json({ order: { ...order, items, customer: customerFor(userOf(req), customer), stylist, bill: billFor(userOf(req), bill) } });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/', (req: Request, res: Response) => {
  try {
    const { customer_id, stylist_id, special_instructions, items } = req.body;
    const order = createOrder({
      userId: (req as AuthedRequest).user!.userId,
      customerId: customer_id, stylistId: stylist_id, specialInstructions: special_instructions, items,
    });
    res.status(201).json({ order: withItems(order) });
  } catch (error: any) {
    sendOrderError(res, error);
  }
});

router.post('/:id/items', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as any;
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (['completed', 'cancelled'].includes(order.status)) {
      return res.status(400).json({ error: 'Cannot add items to a completed or cancelled order' });
    }
    const { items, stylist_id } = req.body;
    const updated = withTxn(() => {
      insertOrderItems(order.id, items, { customerId: order.customer_id, stylistId: stylist_id, isNewOrder: false });
      return recalculateOrder(order.id);
    });
    res.json({ order: withItems(updated) });
  } catch (error: any) {
    sendOrderError(res, error);
  }
});

router.patch('/:id/status', (req: Request, res: Response) => {
  try {
    const { status, reason } = req.body;
    if (!status) return res.status(400).json({ error: 'Status is required' });

    const validStatuses = ['in-service', 'completed', 'cancelled'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: `Invalid status. Use: ${validStatuses.join(', ')}` });
    }

    const db = getDatabase();
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as any;
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.status === 'cancelled') return res.status(409).json({ error: 'This order is cancelled' });
    if (status === 'cancelled') {
      if (!hasPermission((req as AuthedRequest).user!.userId, 'orders.item.cancel')) {
        return res.status(403).json({ error: 'You do not have permission to cancel orders' });
      }
      if (db.prepare("SELECT id FROM bills WHERE order_id = ? AND (payment_status = 'paid' OR paid_amount > 0)").get(order.id)) {
        return res.status(409).json({ error: 'This order has payments and cannot be cancelled' });
      }
    }

    const nowStr = now();

    const { updatedOrder, orderItems } = withTxn(() => {
      switch (status) {
        case 'in-service':
          db.prepare('UPDATE orders SET status = ?, in_service_at = ?, updated_at = ? WHERE id = ?').run(status, nowStr, nowStr, req.params.id);
          break;
        case 'completed':
          db.prepare('UPDATE orders SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?').run(status, nowStr, nowStr, req.params.id);
          db.prepare(`UPDATE order_items SET status = 'served', updated_at = ? WHERE order_id = ? AND status IN ('pending', 'in-service')`).run(nowStr, req.params.id);
          break;
        case 'cancelled': {
          // Items cancelled one by one have already gone back to stock.
          const items = db.prepare("SELECT product_id, quantity FROM order_items WHERE order_id = ? AND status != 'cancelled'").all(req.params.id) as any[];
          for (const item of items) returnStock(item.product_id, item.quantity);
          db.prepare('UPDATE orders SET status = ?, cancelled_at = ?, cancellation_reason = ?, updated_at = ? WHERE id = ?').run(status, nowStr, reason ?? null, nowStr, req.params.id);
          // Its appointment can be changed or checked out again.
          db.prepare("UPDATE appointments SET order_id = NULL, status = 'arrived', updated_at = ? WHERE order_id = ?").run(nowStr, req.params.id);
          break;
        }
      }

      const updatedOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as any;
      const orderItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(req.params.id).map(parseItemJson);
      return { updatedOrder, orderItems };
    });

    res.json({ order: Object.assign({}, updatedOrder, { items: orderItems }) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export const orderRoutes = router;
