import { Router, Request, Response } from 'express';
import { getDatabase, now, withTxn } from '../db';
import { fromMinorUnits, orderTaxBreakdown, recalculateOrder, sendOrderError, toMinorUnits } from '../services/order-totals';
import { generateBillNumber, todayBounds } from '../services/store-context';

const router = Router();

router.get('/', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    let query = 'SELECT * FROM bills WHERE 1=1';
    const params: any[] = [];

    if (req.query.status) { query += ' AND payment_status = ?'; params.push(req.query.status); }
    if (req.query.order_id) { query += ' AND order_id = ?'; params.push(req.query.order_id); }
    if (req.query.customer_id) { query += ' AND customer_id = ?'; params.push(req.query.customer_id); }
    if (req.query.today === 'true') { query += ' AND datetime(created_at) >= ? AND datetime(created_at) < ?'; params.push(...todayBounds()); }
    query += ' ORDER BY created_at DESC';
    if (req.query.per_page) query += ` LIMIT ${parseInt(req.query.per_page as string)}`;

    res.json({ bills: db.prepare(query).all(...params) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
    if (!bill) return res.status(404).json({ error: 'Bill not found' });
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get((bill as any).order_id);
    const customer = (bill as any).customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get((bill as any).customer_id) : null;
    res.json({ bill: { ...bill, order, customer } });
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

router.post('/:id/payment', (req: Request, res: Response) => {
  try {
    const { method, amount, transaction_id, notes } = req.body;
    if (!method) return res.status(400).json({ error: 'Payment method is required' });

    const db = getDatabase();
    const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id) as any;
    if (!bill) return res.status(404).json({ error: 'Bill not found' });
    if (bill.payment_status === 'paid') return res.status(400).json({ error: 'Bill is already paid' });
    if ((db.prepare('SELECT status FROM orders WHERE id = ?').get(bill.order_id) as any)?.status === 'cancelled') {
      return res.status(409).json({ error: 'This order is cancelled' });
    }

    const outstanding = Math.max(0, toMinorUnits(bill.total) - toMinorUnits(bill.paid_amount || 0));
    const omitted = amount === undefined || amount === null || amount === '';
    const tendered = omitted ? outstanding : toMinorUnits(['number', 'string'].includes(typeof amount) && Number.isFinite(Number(amount)) ? Number(amount) : 0);
    if (!omitted && tendered <= 0) return res.status(400).json({ error: 'Payment amount must be more than zero' });
    if (tendered > outstanding && method !== 'cash') {
      return res.status(400).json({ error: 'Payment is more than the outstanding balance', balance: fromMinorUnits(outstanding) });
    }
    // Only what settles the bill is a sale; the rest of the cash goes back to the customer.
    const applied = Math.min(tendered, outstanding);
    const paidAmount = fromMinorUnits(applied);

    if (method === 'wallet') {
      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(bill.customer_id) as any;
      if (!customer) return res.status(400).json({ error: 'Customer not found for wallet payment' });
      const credits = db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM loyalty_ledger WHERE customer_id = ? AND type = 'credit' AND (expires_at IS NULL OR expires_at > datetime('now'))`).get(bill.customer_id) as { total: number };
      const debits = db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM loyalty_ledger WHERE customer_id = ? AND type = 'debit'`).get(bill.customer_id) as { total: number };
      const walletBalance = Math.max(0, credits.total - debits.total);
      if (walletBalance < paidAmount) return res.status(400).json({ error: 'Insufficient wallet balance', balance: walletBalance });
    }

    const newPaidAmount = fromMinorUnits(toMinorUnits(bill.paid_amount || 0) + applied);
    const newBalance = fromMinorUnits(outstanding - applied);
    const paymentStatus = applied === outstanding ? 'paid' : 'partial';

    const existingPayments: any[] = (() => {
      if (!bill.payment_details) return [];
      try { const p = JSON.parse(bill.payment_details); return Array.isArray(p) ? p : [p]; } catch { return []; }
    })();
    existingPayments.push({ method, amount: paidAmount, transaction_id, notes, timestamp: now() });

    const result = withTxn(() => {
      if (method === 'wallet') {
        db.prepare(`INSERT INTO loyalty_ledger (customer_id, bill_id, type, amount, description, created_at, updated_at) VALUES (?, ?, 'debit', ?, ?, ?, ?)`)
          .run(bill.customer_id, bill.id, paidAmount, `Payment for bill ${bill.bill_number}`, now(), now());
      }

      db.prepare(`UPDATE bills SET paid_amount = ?, balance = ?, payment_status = ?, payment_details = ?, paid_at = CASE WHEN ? = 'paid' THEN ? ELSE paid_at END, updated_at = ? WHERE id = ?`)
        .run(newPaidAmount, newBalance, paymentStatus, JSON.stringify(existingPayments), paymentStatus, paymentStatus === 'paid' ? now() : null, now(), req.params.id);

      if (paymentStatus === 'paid') {
        db.prepare("UPDATE orders SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), bill.order_id);
        db.prepare(`UPDATE order_items SET status = 'served', updated_at = ? WHERE order_id = ? AND status IN ('pending', 'in-service')`).run(now(), bill.order_id);
      }

      return {
        bill: db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id),
        ...(method === 'cash' ? { change: fromMinorUnits(tendered - applied) } : {}),
      };
    });

    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/:id/applyDiscount', (req: Request, res: Response) => {
  try {
    const { type, value, reason } = req.body;
    if (!type || !['percentage', 'fixed'].includes(type)) return res.status(400).json({ error: 'Valid discount type required (percentage, fixed)' });
    const amount = Number(value);
    if (value === undefined || value === null || value === '' || !Number.isFinite(amount) || amount < 0 || (type === 'percentage' && amount > 100)) {
      return res.status(400).json({ error: 'Valid discount value required' });
    }

    const db = getDatabase();
    const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id) as any;
    if (!bill) return res.status(404).json({ error: 'Bill not found' });
    if (bill.payment_status === 'paid') return res.status(400).json({ error: 'Cannot apply discount to a paid bill' });

    const updatedBill = withTxn(() => {
      db.prepare('UPDATE orders SET discount_type = ?, discount_value = ?, discount_reason = ? WHERE id = ?')
        .run(type, amount, reason || null, bill.order_id);
      recalculateOrder(bill.order_id);
      return db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
    });

    res.json({ bill: updatedBill });
  } catch (error: any) {
    sendOrderError(res, error);
  }
});

router.post('/:id/markPrinted', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id);
    if (!bill) return res.status(404).json({ error: 'Bill not found' });
    db.prepare('UPDATE bills SET printed_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), req.params.id);
    res.json({ bill: db.prepare('SELECT * FROM bills WHERE id = ?').get(req.params.id) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export const billRoutes = router;
