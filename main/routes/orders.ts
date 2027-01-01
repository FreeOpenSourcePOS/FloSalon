import { Router, Request, Response } from 'express';
import { getDatabase, now, parseItemJson, withTxn } from '../db';
import { hasPermission, requirePermission, type AuthedRequest } from '../services/authorization';
import { fromMinorUnits, OrderInputError, recalculateOrder, sendOrderError } from '../services/order-totals';
import { applyUse, orderPackagePaid, releaseLine } from '../services/prepaid-ticket';
import { addItems, cancelTicket, changePrice, createOrder, hasPayments, isPaid } from '../services/orders';
import { followAdded, releaseTicket } from '../services/visit-ticket';
import { PEOPLE } from '../services/staff';
import { todayBounds } from '../services/store-context';
import { billFor, canSeeOrder, customerFor, ownOrder, seesAll } from '../services/visibility';

const router = Router();

/** What the package method pays of an unpaid ticket, so that the desk asks the client only for the rest. */
function prepaidDue(orderId: number): { prepaid_due?: number } {
  const due = isPaid(orderId) ? 0 : orderPackagePaid(orderId);
  return due ? { prepaid_due: fromMinorUnits(due) } : {};
}

function withItems(order: any) {
  const items = getDatabase().prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id).map(parseItemJson);
  return { ...order, items, ...prepaidDue(order.id) };
}

/** Which of these tickets have been refunded, in one query. A flag, not a sum: not every role may see refunds. */
function refundStates(orderIds: number[]) {
  const rows = getDatabase().prepare(`SELECT r.order_id, b.total - SUM(r.total) < 0.0004 AS whole
    FROM refunds r JOIN bills b ON b.id = r.bill_id WHERE r.order_id IN (SELECT value FROM json_each(?)) GROUP BY r.order_id`)
    .all(JSON.stringify(orderIds)) as { order_id: number; whole: number }[];
  return new Map(rows.map((row) => [row.order_id, row.whole ? 'full' as const : 'part' as const]));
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
    const refunded = refundStates(orders.map((order: any) => order.id));
    const ordersWithRelations = orders.map((order: any) => {
      const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id).map(parseItemJson);
      const customer = order.customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(order.customer_id) : null;
      const stylist = order.stylist_id ? db.prepare(`SELECT id, name, role FROM ${PEOPLE} people WHERE id = ?`).get(order.stylist_id) : null;
      const bill = db.prepare('SELECT * FROM bills WHERE order_id = ?').get(order.id) as any;
      return { ...order, items, customer: customerFor(userId, customer), stylist, bill: billFor(userId, bill), refund: refunded.get(order.id) ?? null };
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
    const stylist = (order as any).stylist_id ? db.prepare(`SELECT id, name, role FROM ${PEOPLE} people WHERE id = ?`).get((order as any).stylist_id) : null;
    const bill = db.prepare('SELECT * FROM bills WHERE order_id = ?').get(req.params.id);

    const { id } = order as { id: number };
    const refund = refundStates([id]).get(id) ?? null;

    res.json({ order: { ...order, items, customer: customerFor(userOf(req), customer), stylist, bill: billFor(userOf(req), bill), refund, ...prepaidDue(id) } });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/', (req: Request, res: Response) => {
  try {
    const { customer_id, stylist_id, special_instructions, items, discount_reason, approval } = req.body;
    const order = createOrder({
      userId: (req as AuthedRequest).user!.userId,
      customerId: customer_id, stylistId: stylist_id, specialInstructions: special_instructions, items,
      discountReason: discount_reason, approval,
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
    const updated = withTxn(() => {
      const { last } = db.prepare('SELECT COALESCE(MAX(id), 0) AS last FROM order_items').get() as { last: number };
      const totalled = addItems(order, userOf(req), req.body);
      followAdded(order.id, last, userOf(req));
      return totalled;
    });
    res.json({ order: withItems(updated) });
  } catch (error: any) {
    sendOrderError(res, error);
  }
});

router.post('/:id/items/:itemId/price', requirePermission('bills.manage'), (req: Request, res: Response) => {
  try {
    res.json({ order: withItems(changePrice(String(req.params.id), String(req.params.itemId), userOf(req), req.body ?? {})) });
  } catch (error: any) {
    sendOrderError(res, error);
  }
});

/** A change to what a line of an unpaid ticket uses, and the totals that follow. */
const prepaidChange = (change: (orderId: string, itemId: string, req: Request) => void) => (req: Request, res: Response) => {
  try {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const order = withTxn(() => {
      const db = getDatabase();
      const row = db.prepare('SELECT status FROM orders WHERE id = ?').get(id) as { status: string } | undefined;
      if (!row || !db.prepare('SELECT 1 FROM order_items WHERE id = ? AND order_id = ?').get(itemId, id)) {
        throw new OrderInputError('Item not found in this order', 404);
      }
      if (row.status === 'cancelled') throw new OrderInputError('This order is cancelled', 409);
      if (isPaid(id)) throw new OrderInputError('This order is paid', 409);
      change(id, itemId, req);
      return recalculateOrder(id);
    });
    res.json({ order: withItems(order) });
  } catch (error: any) {
    sendOrderError(res, error);
  }
};

router.put('/:id/items/:itemId/prepaid', requirePermission('prepaid.use'),
  prepaidChange((orderId, itemId, req) => applyUse(orderId, itemId, req.body ?? {}, userOf(req))));
router.delete('/:id/items/:itemId/prepaid', requirePermission('prepaid.use'),
  prepaidChange((_orderId, itemId, req) => releaseLine(Number(itemId), userOf(req))));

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
      if (hasPayments(order.id)) {
        return res.status(409).json({ error: 'This order has payments and cannot be cancelled' });
      }
    }
    // A paid ticket keeps its status for good.
    if (isPaid(order.id)) return res.status(409).json({ error: 'This order is paid' });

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
        case 'cancelled':
          cancelTicket(order.id, userOf(req), reason ?? null, nowStr);
          releaseTicket(order.id);
          break;
      }

      const updatedOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as any;
      const orderItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(req.params.id).map(parseItemJson);
      return { updatedOrder, orderItems };
    });

    res.json({ order: Object.assign({}, updatedOrder, { items: orderItems }) });
  } catch (error: any) {
    sendOrderError(res, error);
  }
});

export const orderRoutes = router;
