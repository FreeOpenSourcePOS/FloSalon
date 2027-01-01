import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { getDatabase, now, withTxn } from '../db';
import { auditChange } from '../services/audit';
import type { AuthedRequest } from '../services/authorization';
import { moveStock } from '../services/stock';
import { getActivePack } from '../services/tax-packs';
import { STOCK_LIMITS } from '../../shared/stock-types';

const router = Router();

/** The parts of a service besides the active time, in minutes (docs/design/scheduler.md 3.2). */
const TIMING = ['processing_minutes', 'finishing_minutes', 'cleanup_minutes'] as const;

/** A group must have a room or some equipment in it. A product may keep the one it has. */
function timingProblem(body: any, current?: unknown): string | null {
  const bad = TIMING.some((key) => body[key] != null && !(Number.isInteger(body[key]) && body[key] >= 0 && body[key] <= 1440));
  if (bad) return 'Processing, finishing and clean-up are whole minutes from 0 to 1440';
  const group = body.resource_group;
  if (group === undefined || group === null || group === '' || group === current) return null;
  return getDatabase().prepare('SELECT 1 FROM resources WHERE group_name = ?').get(String(group)) ? null : 'Unknown room or equipment group';
}

/** Empty means "use the pack's default for this kind of product". */
/** Optional. HSN codes have 4, 6 or 8 digits and SAC codes 6. */
const validHsnSac = (code: unknown): boolean =>
  code === undefined || code === null || code === '' || (typeof code === 'string' && /^\d{4,8}$/.test(code));
const BAD_HSN_SAC = 'An HSN or SAC code has 4 to 8 digits';

function validTaxCategory(id: unknown, current?: unknown): boolean {
  // A product may keep a category of another pack; it then follows the active pack's default.
  if (id === undefined || id === null || id === '' || id === current) return true;
  if (typeof id !== 'string') return false;
  const pack = getActivePack();
  return !pack || pack.categories.some((category) => category.id === id);
}

/** A quantity typed on the product form, which the opening row takes. */
function validQuantity(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  const quantity = Number(value);
  return Number.isFinite(quantity) && quantity >= 0 && quantity <= STOCK_LIMITS.maxQuantity;
}
const BAD_QUANTITY = `Stock is a number from 0 to ${STOCK_LIMITS.maxQuantity}`;

/** Brings a newly tracked product to `quantity`. Call inside a transaction. */
function openStock(productId: string, quantity: number, userId: string): void {
  const { held } = getDatabase().prepare('SELECT COALESCE(stock_quantity, 0) AS held FROM products WHERE id = ?').get(productId) as { held: number };
  moveStock({ productId, change: quantity - held, reason: 'opening', userId });
}

router.param('id', (_req, res, next, id) => {
  if (getDatabase().prepare('SELECT 1 FROM products WHERE id = ? AND sells IS NOT NULL').get(id)) res.status(404).json({ error: 'Product not found' });
  else next();
});

router.get('/', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    // The rows behind packages, memberships and vouchers are sold from those, not from the product lists.
    let query = 'SELECT * FROM products WHERE deleted_at IS NULL AND sells IS NULL';
    const params: any[] = [];

    if (req.query.category_id) { query += ' AND category_id = ?'; params.push(req.query.category_id); }
    if (req.query.active === 'true' || req.query.active === '1') query += ' AND is_active = 1';
    if (req.query.kind) { query += ' AND kind = ?'; params.push(req.query.kind); }
    if (req.query.search) {
      query += ' AND (name LIKE ? OR sku LIKE ?)';
      const s = `%${req.query.search}%`;
      params.push(s, s);
    }
    if (req.query.low_stock === 'true') query += ' AND track_inventory = 1 AND stock_quantity <= low_stock_threshold';

    query += ' ORDER BY sort_order, name';

    const products = db.prepare(query).all(...params).map((product: any) => {
      const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(product.category_id);
      const addonGroupIds = db.prepare('SELECT addon_group_id FROM addon_group_product WHERE product_id = ?').all(product.id).map((r: any) => r.addon_group_id);
      const addonGroups = addonGroupIds.length > 0
        ? db.prepare(`SELECT * FROM addon_groups WHERE id IN (${addonGroupIds.map(() => '?').join(',')})`).all(...addonGroupIds)
        : [];
      const addonGroupsWithAddons = addonGroups.map((group: any) => ({ ...group, addons: db.prepare('SELECT * FROM addons WHERE addon_group_id = ?').all(group.id) }));
      return { ...product, category, addon_groups: addonGroupsWithAddons };
    });

    res.json({ products });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const category = db.prepare('SELECT * FROM categories WHERE id = ?').get((product as any).category_id);
    const addonGroupIds = db.prepare('SELECT addon_group_id FROM addon_group_product WHERE product_id = ?').all(req.params.id).map((r: any) => r.addon_group_id);
    const addonGroups = addonGroupIds.length > 0
      ? db.prepare(`SELECT * FROM addon_groups WHERE id IN (${addonGroupIds.map(() => '?').join(',')})`).all(...addonGroupIds)
      : [];
    const addonGroupsWithAddons = addonGroups.map((group: any) => ({ ...group, addons: db.prepare('SELECT * FROM addons WHERE addon_group_id = ?').all(group.id) }));

    res.json({ product: { ...product, category, addonGroups: addonGroupsWithAddons } });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/', (req: Request, res: Response) => {
  try {
    const {
      category_id, name, sku, description, price, cost_price,
      tax_type, tax_rate, track_inventory, stock_quantity, low_stock_threshold,
      is_active, sort_order, cb_percent, tags, addon_group_ids,
      kind, service_duration_minutes, tax_category_id, hsn_sac,
      processing_minutes, finishing_minutes, cleanup_minutes, resource_group,
    } = req.body;

    if (!name || price === undefined) return res.status(400).json({ error: 'Name and price are required' });
    if (!validTaxCategory(tax_category_id)) return res.status(400).json({ error: 'Unknown tax category' });
    if (!validHsnSac(hsn_sac)) return res.status(400).json({ error: BAD_HSN_SAC });
    const timing = timingProblem(req.body);
    if (timing) return res.status(400).json({ error: timing });

    if (track_inventory && !validQuantity(stock_quantity)) return res.status(400).json({ error: BAD_QUANTITY });

    const db = getDatabase();
    const id = uuidv4();
    withTxn(() => {
    db.prepare(`
      INSERT INTO products (id, category_id, name, sku, description, price, cost,
        tax_type, tax_rate, track_inventory, stock_quantity, low_stock_threshold,
        is_active, sort_order, cb_percent, tags, kind, service_duration_minutes, tax_category_id, hsn_sac,
        processing_minutes, finishing_minutes, cleanup_minutes, resource_group, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, category_id || null, name, sku || null, description || null, price, cost_price || 0,
      tax_type || 'none', tax_rate || 0,
      track_inventory ? 1 : 0, low_stock_threshold || 0,
      is_active !== false ? 1 : 0,
      sort_order || 0, cb_percent || 0, JSON.stringify(tags || []),
      kind || 'service', service_duration_minutes || 0, tax_category_id || null, hsn_sac || null,
      processing_minutes || 0, finishing_minutes || 0, cleanup_minutes || 0, resource_group || null,
      now(), now()
    );

    if (addon_group_ids && addon_group_ids.length > 0) {
      const insertAgp = db.prepare('INSERT INTO addon_group_product (addon_group_id, product_id) VALUES (?, ?)');
      for (const agId of addon_group_ids) insertAgp.run(agId, id);
    }
    if (track_inventory) openStock(id, Number(stock_quantity) || 0, (req as AuthedRequest).user!.userId);
    });

    res.status(201).json({ product: db.prepare('SELECT * FROM products WHERE id = ?').get(id) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/:id', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const product = db.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    if (!product) return res.status(404).json({ error: 'Product not found' });

    const {
      category_id, name, sku, description, price, cost_price,
      tax_type, tax_rate, track_inventory, stock_quantity, low_stock_threshold,
      is_active, sort_order, cb_percent, tags, addon_group_ids,
      kind, service_duration_minutes, tax_category_id, hsn_sac,
      processing_minutes, finishing_minutes, cleanup_minutes, resource_group,
    } = req.body;
    if (!validTaxCategory(tax_category_id, (product as any).tax_category_id)) return res.status(400).json({ error: 'Unknown tax category' });
    if (!validHsnSac(hsn_sac)) return res.status(400).json({ error: BAD_HSN_SAC });
    const timing = timingProblem(req.body, (product as any).resource_group);
    if (timing) return res.status(400).json({ error: timing });
    // Once tracked, the quantity changes only with what happens to the stock: this form may be older than the last sale.
    const tracking = track_inventory === undefined || track_inventory === null ? null : Number(!!track_inventory);
    const opens = tracking === 1 && !(product as any).track_inventory
      && stock_quantity !== undefined && stock_quantity !== null && stock_quantity !== '';
    if (opens && Number(stock_quantity) !== (product as any).stock_quantity && !validQuantity(stock_quantity)) {
      return res.status(400).json({ error: BAD_QUANTITY });
    }

    withTxn(() => {
    db.prepare(`
      UPDATE products SET
        category_id = CASE WHEN ? THEN ? ELSE category_id END, name = COALESCE(?, name),
        sku = COALESCE(?, sku), description = COALESCE(?, description), price = COALESCE(?, price),
        cost = COALESCE(?, cost), tax_type = COALESCE(?, tax_type), tax_rate = COALESCE(?, tax_rate),
        track_inventory = COALESCE(?, track_inventory),
        low_stock_threshold = COALESCE(?, low_stock_threshold),
        is_active = COALESCE(?, is_active), sort_order = COALESCE(?, sort_order),
        cb_percent = COALESCE(?, cb_percent), tags = COALESCE(?, tags),
        kind = COALESCE(?, kind), service_duration_minutes = COALESCE(?, service_duration_minutes),
        tax_category_id = CASE WHEN ? THEN ? ELSE tax_category_id END,
        hsn_sac = CASE WHEN ? THEN ? ELSE hsn_sac END,
        processing_minutes = COALESCE(?, processing_minutes), finishing_minutes = COALESCE(?, finishing_minutes),
        cleanup_minutes = COALESCE(?, cleanup_minutes),
        resource_group = CASE WHEN ? THEN ? ELSE resource_group END,
        updated_at = ?
      WHERE id = ?
    `).run(
      category_id !== undefined ? 1 : 0, category_id || null, name, sku, description, price, cost_price,
      tax_type, tax_rate,
      tracking,
      low_stock_threshold,
      is_active !== undefined ? (is_active ? 1 : 0) : null,
      sort_order, cb_percent,
      tags ? JSON.stringify(tags) : null,
      kind, service_duration_minutes,
      tax_category_id !== undefined ? 1 : 0, tax_category_id || null,
      hsn_sac !== undefined ? 1 : 0, hsn_sac || null,
      processing_minutes, finishing_minutes, cleanup_minutes,
      resource_group !== undefined ? 1 : 0, resource_group || null,
      now(), req.params.id
    );
    if (opens) openStock(String(req.params.id), Number(stock_quantity), (req as AuthedRequest).user!.userId);
    const saved = db.prepare('SELECT name, price FROM products WHERE id = ?').get(req.params.id) as { name: string; price: number };
    auditChange({ userId: (req as AuthedRequest).user!.userId, action: 'price.catalogue', entity: 'product', entityId: String(req.params.id) },
      { price: (product as any).price }, { price: saved.price }, saved.name);

    if (addon_group_ids !== undefined) {
      db.prepare('DELETE FROM addon_group_product WHERE product_id = ?').run(req.params.id);
      if (addon_group_ids && addon_group_ids.length > 0) {
        const insertAgp = db.prepare('INSERT INTO addon_group_product (addon_group_id, product_id) VALUES (?, ?)');
        for (const agId of addon_group_ids) insertAgp.run(agId, req.params.id);
      }
    }
    });

    res.json({ product: db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/:id', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    if (!db.prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(req.params.id)) {
      return res.status(404).json({ error: 'Product not found' });
    }
    db.prepare('UPDATE products SET deleted_at = ? WHERE id = ?').run(now(), req.params.id);
    res.json({ message: 'Product deleted' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export const productRoutes = router;
