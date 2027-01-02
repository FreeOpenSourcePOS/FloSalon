import { Express } from 'express';
import { appointmentRoutes } from './appointments';
import { authRoutes } from './auth';
import { categoryRoutes } from './categories';
import { productRoutes } from './products';
import { addonGroupRoutes } from './addon-groups';
import { orderRoutes } from './orders';
import { orderItemRoutes } from './order-items';
import { billRoutes } from './bills';
import { customerRoutes } from './customers';
import { staffRoutes } from './staff';
import { settingsRoutes } from './settings';
import { reportRoutes } from './reports';
import { printerRoutes } from './printers';
import { databaseRoutes } from './database';
import { connectRoutes } from './connect';
import { supportTicketRoutes } from './support-ticket';
import { taxPackRoutes } from './tax-packs';
import { visitRoutes } from './visits';
import { scheduleRoutes } from './schedule';
import { boardRoutes } from './board';
import { printSlipRoutes } from './print-slip';
import { discountRoutes } from './discounts';
import { refundRoutes } from './refunds';
import { cashRoutes } from './cash';
import { payRoutes } from './pay';
import { auditRoutes } from './audit';
import { clientRoutes } from './clients';
import { prepaidRoutes } from './prepaid';
import { reminderRoutes } from './reminders';
import { waitlistRoutes } from './waitlist';
import { stockRoutes } from './stock';
import { requirePermission, requirePermissionForWrites, type AuthedRequest } from '../services/authorization';
import { canSeeCustomer, customerFor } from '../services/visibility';
import { previewOrder, sendOrderError, setItemCancelled } from '../services/order-totals';
import { publishWrites } from '../services/live';
import { getDatabase } from '../db';

export function registerRoutes(app: Express): void {
  app.use(publishWrites);
  app.use('/api/auth', authRoutes);
  app.use('/api/categories', requirePermissionForWrites('catalog.manage'), categoryRoutes);
  app.use('/api/products', requirePermissionForWrites('catalog.manage'), productRoutes);
  app.use('/api/addon-groups', requirePermissionForWrites('catalog.manage'), addonGroupRoutes);
  app.use('/api/orders', requirePermission('orders.use'), orderRoutes);
  app.use('/api/order-items', requirePermission('orders.use'), orderItemRoutes);
  app.use('/api/appointments', requirePermission('appointments.use'), appointmentRoutes);
  app.use('/api/appointments', requirePermission('appointments.use'), visitRoutes);
  app.use('/api/reminders', requirePermission('appointments.manage'), reminderRoutes);
  app.use('/api/waitlist', requirePermission('appointments.manage'), waitlistRoutes);
  app.use('/api/stock', requirePermission('stock.view'), requirePermissionForWrites('stock.manage'), stockRoutes);
  app.use('/api/schedule', requirePermission('appointments.use'), scheduleRoutes);
  app.use('/api/board', requirePermission('appointments.manage'), boardRoutes);
  app.use('/api/print', requirePermission('printers.print'), printSlipRoutes);
  app.use('/api/bills', requirePermissionForWrites('bills.manage'), billRoutes);
  app.use('/api/customers', customerRoutes);
  app.use('/api/clients', clientRoutes);
  app.use('/api/prepaid', prepaidRoutes);
  app.use('/api/discounts', discountRoutes);
  app.use('/api/refunds', refundRoutes);
  app.use('/api/cash', cashRoutes);
  app.use('/api/pay', payRoutes);
  app.use('/api/audit', requirePermission('audit.view'), auditRoutes);
  app.use('/api/staff', staffRoutes);
  app.use('/api/users', staffRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/reports', requirePermission('reports.view'), reportRoutes);
  app.use('/api/printers', printerRoutes);
  app.use('/api/connect', connectRoutes);
  app.use('/api/support-ticket', supportTicketRoutes);
  app.use('/api/tax-packs', taxPackRoutes);
  app.use('/api/db', requirePermission('database.manage'), databaseRoutes);

  app.post('/api/tax/preview', (req, res) => {
    try {
      res.json(previewOrder(req.body, (req as AuthedRequest).user!.userId));
    } catch (error: any) {
      sendOrderError(res, error);
    }
  });

  app.get('/api/customers-search', requirePermission('records.view-all'), (req, res) => {
    try {
      const { q } = req.query;
      if (!q || String(q).length < 2) return res.json([]);
      const db = getDatabase();
      const searchTerm = `%${q}%`;
      const customers = db.prepare(`SELECT * FROM customers WHERE erased_at IS NULL AND (phone LIKE ? OR name LIKE ? OR email LIKE ?) ORDER BY name LIMIT 20`).all(searchTerm, searchTerm, searchTerm);
      res.json(customers);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  app.get('/api/crm/lookup', requirePermission('customers.use'), (req, res) => {
    try {
      const { phone } = req.query;
      if (!phone) return res.status(400).json({ error: 'Phone number required' });
      const db = getDatabase();
      const customer = db.prepare('SELECT * FROM customers WHERE phone = ?').get(phone) as { id: string } | undefined;
      if (!customer) return res.json({ found: false, customer: null });
      // A full number finds a walk-in; the notes come only once they are one's own customer.
      const userId = (req as AuthedRequest).user!.userId;
      const found = customerFor(userId, customer);
      if (!canSeeCustomer(userId, customer.id)) delete found.notes;
      res.json({ found: true, customer: found });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  for (const action of ['cancel', 'restore'] as const) {
    app.patch(`/api/orders/:orderId/items/:itemId/${action}`, requirePermission('orders.item.cancel'), (req, res) => {
      try {
        const userId = (req as AuthedRequest).user!.userId;
        res.json({ order: setItemCancelled(String(req.params.orderId), String(req.params.itemId), action === 'cancel', userId) });
      } catch (error: any) {
        sendOrderError(res, error);
      }
    });
  }
}
