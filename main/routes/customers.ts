import { Router, Request, Response } from 'express';
import { getDatabase, getSettingValue, now } from '../db';
import { normalizeOptionalPhone } from '../lib/phone';
import { requirePermission, type AuthedRequest } from '../services/authorization';
import { canSeeCustomer, customerFor, seesAll } from '../services/visibility';
import { notBuilt } from './not-built';

const router = Router();
/** The customer list, its search, wallets and edits. */
const everyone = requirePermission('records.view-all');
const userOf = (req: Request) => (req as AuthedRequest).user!.userId;

function getWalletBalance(customerId: string | number): number {
  const db = getDatabase();
  const credits = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) as total FROM loyalty_ledger
    WHERE customer_id = ? AND type = 'credit' AND (expires_at IS NULL OR expires_at > datetime('now'))
  `).get(customerId) as { total: number };

  const debits = db.prepare(`
    SELECT COALESCE(SUM(amount), 0) as total FROM loyalty_ledger
    WHERE customer_id = ? AND type = 'debit'
  `).get(customerId) as { total: number };

  return Math.max(0, credits.total - debits.total);
}

// Cleanup endpoint: delete all customers with null IDs - must be before /:id
router.delete('/admin/cleanup', requirePermission('customers.delete'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const result = db.prepare("DELETE FROM customers WHERE id IS NULL").run();
    res.json({ message: `Deleted ${result.changes} customers with null IDs` });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/', everyone, (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    let query = 'SELECT c.*, COALESCE((SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id), 0) as visits_count, COALESCE((SELECT SUM(total) FROM orders o WHERE o.customer_id = c.id), 0) as total_spent FROM customers c WHERE 1=1';
    const params: any[] = [];

    if (req.query.search) {
      const search = `%${req.query.search}%`;
      query += ' AND (c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?)';
      params.push(search, search, search);
    }

    query += ' ORDER BY c.name';

    if (req.query.per_page) {
      query += ` LIMIT ${parseInt(req.query.per_page as string)}`;
    }

    const customers = db.prepare(query).all(...params);
    res.json({ data: customers });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/search', everyone, (req: Request, res: Response) => {
  try {
    const { q } = req.query;
    if (!q || String(q).length < 2) {
      return res.status(400).json({ error: 'Search query must be at least 2 characters' });
    }

    const db = getDatabase();
    const searchTerm = `%${q}%`;

    const customers = db.prepare(`
      SELECT * FROM customers
      WHERE phone LIKE ? OR name LIKE ? OR email LIKE ?
      ORDER BY name LIMIT 20
    `).all(searchTerm, searchTerm, searchTerm);

    res.json({ customers });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
    if (!customer || !canSeeCustomer(userOf(req), req.params.id)) {
      return res.status(404).json({ error: 'Customer not found' });
    }
    if (!seesAll(userOf(req))) return res.json({ customer: customerFor(userOf(req), customer) });

    const walletBalance = getWalletBalance(req.params.id);
    const loyaltyHistory = db.prepare(`
      SELECT * FROM loyalty_ledger WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50
    `).all(req.params.id);

    const recentOrders = db.prepare(`
      SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 10
    `).all(req.params.id);

    res.json({ customer: { ...customer, walletBalance, loyaltyHistory, recentOrders } });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id/wallet', everyone, (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const customerId = req.params.id;
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const balance = getWalletBalance(customerId);
    const transactions = db.prepare(`
      SELECT * FROM loyalty_ledger WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50
    `).all(req.params.id);

    res.json({ balance, transactions });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/', requirePermission('customers.use'), (req: Request, res: Response) => {
  try {
    const { name, email, address, notes, gstin, customer_state_code } = req.body;
    const parsedPhone = normalizeOptionalPhone(req.body.phone, getSettingValue('country') || '');
    if (!parsedPhone.valid) return res.status(400).json({ error: parsedPhone.error, message: parsedPhone.error });
    const phone = parsedPhone.e164;

    if (!name || !name.trim()) {
      return res.status(400).json({ message: 'Name is required' });
    }

    const db = getDatabase();

    if (phone) {
      const existing = db.prepare('SELECT * FROM customers WHERE phone = ?').get(phone);
      if (existing) {
        return res.status(400).json({ message: 'Customer with this phone already exists' });
      }
    }

    const id = 'cust-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
    db.prepare(`
      INSERT INTO customers (id, phone, country_code, name, email, address, notes, gstin, customer_state_code, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      phone,
      parsedPhone.countryCode,
      String(name).trim(),
      email ? String(email).trim() : null,
      address ? String(address).trim() : null,
      notes ? String(notes).trim() : null,
      gstin ? String(gstin).trim().toUpperCase() : null,
      customer_state_code ? String(customer_state_code).trim() : null,
      now(),
      now()
    );

    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    res.status(201).json({ customer: customerFor(userOf(req), customer) });
  } catch (error: any) {
    console.error('[Customer POST error]', error);
    res.status(500).json({ message: 'Failed to create customer: ' + error.message });
  }
});

router.post('/:id/points', requirePermission('payments.correct'), notBuilt);
router.post('/:id/points/check', requirePermission('payments.correct'), notBuilt);

router.put('/:id', everyone, (req: Request, res: Response) => {
  try {
    const {
      name, email, address, notes, gstin, customer_state_code
    } = req.body;
    const db = getDatabase();

    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    // Numbers saved before v2 may not be in international form; keep one that was not edited.
    const unchanged = String(req.body.phone ?? '').trim() === String((customer as any).phone ?? '');
    const parsedPhone = unchanged
      ? { valid: true, e164: null, countryCode: null, error: undefined }
      : normalizeOptionalPhone(req.body.phone, getSettingValue('country') || '');
    if (!parsedPhone.valid) return res.status(400).json({ error: parsedPhone.error });
    if (parsedPhone.e164 && db.prepare('SELECT id FROM customers WHERE phone = ? AND id != ?').get(parsedPhone.e164, req.params.id)) {
      return res.status(400).json({ error: 'Customer with this phone already exists' });
    }

    // A field that was sent replaces the old value, even when empty; one left out is kept.
    const field = (value: unknown) => [value === undefined ? 0 : 1, String(value ?? '').trim() || null];
    db.prepare(`
      UPDATE customers SET
        phone = CASE WHEN ? THEN ? ELSE phone END,
        name = COALESCE(NULLIF(?, ''), name),
        email = CASE WHEN ? THEN ? ELSE email END,
        country_code = COALESCE(NULLIF(?, ''), country_code),
        address = CASE WHEN ? THEN ? ELSE address END,
        notes = CASE WHEN ? THEN ? ELSE notes END,
        gstin = COALESCE(?, gstin),
        customer_state_code = COALESCE(?, customer_state_code),
        updated_at = ?
      WHERE id = ?
    `).run(
      unchanged || req.body.phone === undefined ? 0 : 1, parsedPhone.e164, name, ...field(email), parsedPhone.countryCode, ...field(address), ...field(notes),
      gstin === undefined ? null : String(gstin).trim().toUpperCase(), customer_state_code === undefined ? null : String(customer_state_code).trim(),
      now(), req.params.id
    );

    const updated = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
    res.json({ customer: updated });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/:id', requirePermission('customers.delete'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    const recentOrders = db.prepare(`
      SELECT * FROM orders WHERE customer_id = ? AND date(created_at) > date('now', '-30 days')
    `).get(req.params.id);
    if (recentOrders) {
      return res.status(400).json({ error: 'Cannot delete customer with recent orders' });
    }

    db.prepare('DELETE FROM customers WHERE id = ?').run(req.params.id);
    res.json({ message: 'Customer deleted' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export const customerRoutes = router;
