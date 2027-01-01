import { Router, Request, Response } from 'express';
import { getDatabase, now, withTxn } from '../db';
import { prepaidOnBill } from '../printers/prepaid-lines';
import {
  discountReason, fromMinorUnits, orderTaxBreakdown, recalculateOrder, recordDiscount, reductionPercent, sendOrderError, toMinorUnits,
} from '../services/order-totals';
import { generateBillNumber, todayBounds } from '../services/store-context';
import { requirePermission, type AuthedRequest } from '../services/authorization';
import { addTip, billPayments, correctPayment, payBill } from '../services/payments';
import { billFor, canSeeOrder, customerFor, ownOrder, seesAll } from '../services/visibility';

const router = Router();

router.get('/', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const userId = (req as AuthedRequest).user!.userId;
    let query = 'SELECT * FROM bills WHERE 1=1';
    const params: any[] = [];

    if (!seesAll(userId)) {
      query += ` AND order_id IN (SELECT id FROM orders WHERE ${ownOrder()})`;
      params.push(userId, userId, userId);
    }

    if (req.query.status) { query += ' AND payment_status = ?'; params.push(req.query.status); }
    if (req.query.order_id) { query += ' AND order_id = ?'; params.push(req.query.order_id); }
    if (req.query.customer_id) { query += ' AND customer_id = ?'; params.push(req.query.customer_id); }
    if (req.query.today === 'true') { query += ' AND datetime(created_at) >= ? AND datetime(created_at) < ?'; params.push(...todayBounds()); }
    query += ' ORDER BY created_at DESC';
    if (req.query.per_page) query += ` LIMIT ${parseInt(req.query.per_page as string)}`;

    res.json({ bills: db.prepare(query).all(...params).map((bill) => billFor(userId, bill)) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
    const userId = (req as AuthedRequest).user!.userId;
    if (!bill || !canSeeOrder(userId, (bill as any).order_id)) return res.status(404).json({ error: 'Bill not found' });
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get((bill as any).order_id);
    const customer = (bill as any).customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get((bill as any).customer_id) : null;
    res.json({ bill: { ...billFor(userId, bill), order, customer: customerFor(userId, customer) } });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

/** What packages and vouchers covered, for the message that says what the receipt says. */
router.get('/:id/prepaid', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const bill = db.prepare('SELECT id, order_id FROM bills WHERE id = ?').get(req.params.id) as { id: number; order_id: number } | undefined;
    if (!bill || !canSeeOrder((req as AuthedRequest).user!.userId, bill.order_id)) return res.status(404).json({ error: 'Bill not found' });
    const items = db.prepare("SELECT * FROM order_items WHERE order_id = ? AND status IS NOT 'cancelled'").all(bill.order_id);
    res.json(prepaidOnBill(bill.id, bill.order_id, items));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/generate', (req: Request, res: Response) => {
  try {
    const { order_id } = req.body;
    if (!order_id) return res.status(400).json({ error: 'Order ID is required' });

    const db = getDatabase();
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(order_id) as any;
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const existingBill = db.prepare('SELECT * FROM bills WHERE order_id = ?').get(order_id);
    if (existingBill) return res.json({ bill: existingBill });
    if (order.status === 'cancelled') return res.status(409).json({ error: 'This order is cancelled' });

    const billNumber = generateBillNumber();
    const result = db.prepare(`
      INSERT INTO bills (bill_number, order_id, customer_id, subtotal, tax_amount, tax_breakdown,
        discount_amount, discount_type, discount_value, discount_reason,
        round_off, total, paid_amount, balance, tax_snapshot, payment_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?)
    `).run(
      billNumber, order_id, order.customer_id, order.subtotal || 0, order.tax_amount || 0, orderTaxBreakdown(order),
      order.discount_amount || 0, order.discount_type, order.discount_value, order.discount_reason,
      order.round_off || 0, order.total || 0, 0, order.total || 0, order.tax_snapshot, now(), now()
    );

    res.status(201).json({ bill: db.prepare('SELECT * FROM bills WHERE id = ?').get(result.lastInsertRowid) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

const userOf = (req: Request) => (req as AuthedRequest).user!.userId;

const answer = (work: (req: Request) => object) => (req: Request, res: Response) => {
  try {
    res.json(work(req));
  } catch (error: any) {
    sendOrderError(res, error);
  }
};

router.get('/:id/payments', requirePermission('bills.manage'), answer((req) => ({ payments: billPayments(req.params.id) })));
router.post('/:id/payment', answer((req) => payBill(req.params.id, userOf(req), req.body)));
router.post('/:id/tip', answer((req) => addTip(req.params.id, userOf(req), req.body)));
router.post('/:id/payments/:paymentId/correct', requirePermission('payments.correct'),
  answer((req) => correctPayment(req.params.id, req.params.paymentId, userOf(req), req.body)));

router.post('/:id/applyDiscount', (req: Request, res: Response) => {
  try {
    const { type, value, reason, approval } = req.body;
    if (!type || !['percentage', 'fixed'].includes(type)) return res.status(400).json({ error: 'Valid discount type required (percentage, fixed)' });
    const amount = Number(value);
    if (value === undefined || value === null || value === '' || !Number.isFinite(amount) || amount < 0 || (type === 'percentage' && amount > 100)) {
      return res.status(400).json({ error: 'Valid discount value required' });
    }

    const db = getDatabase();
    const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id) as any;
    if (!bill) return res.status(404).json({ error: 'Bill not found' });
    if (bill.payment_status === 'paid') return res.status(400).json({ error: 'Cannot apply discount to a paid bill' });

    const order = db.prepare('SELECT status FROM orders WHERE id = ?').get(bill.order_id) as { status: string } | undefined;
    if (order?.status === 'cancelled') return res.status(409).json({ error: 'This order is cancelled' });

    const updatedBill = withTxn(() => {
      const userId = userOf(req);
      // Taking a discount away needs no reason.
      const why = discountReason(userId, reason, amount > 0);
      const before = reductionPercent(bill.order_id);
      db.prepare('UPDATE orders SET discount_type = ?, discount_value = ? WHERE id = ?')
        .run(type, type === 'fixed' ? fromMinorUnits(toMinorUnits(amount)) : amount, bill.order_id);
      recalculateOrder(bill.order_id);
      recordDiscount(bill.order_id, userId, before, { reason: why, approval });
      return db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
    });

    res.json({ bill: updatedBill });
  } catch (error: any) {
    sendOrderError(res, error);
  }
});

export const billRoutes = router;
