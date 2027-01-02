/** Suppliers and purchases (docs/design/stock-reports-phones.md 1). Receiving adds the stock at once. */
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import {
  STOCK_LIMITS,
  type Purchase, type PurchaseLine, type PurchaseList, type PurchaseResponse, type PurchaseSummary, type Supplier,
  type SupplierList, type SupplierResponse,
} from '../../shared/stock-types';
import { getDatabase, now, withTxn } from '../db';
import { audit } from './audit';
import { readDate } from './client-messages';
import { moveStock, notEnough, readQuantity, readStocked, roundMoney, roundQuantity } from './stock';
import { storeContext } from './store-context';
import { object, text } from './visit-draft';
import { fail } from './visit-errors';

// ── Suppliers ────────────────────────────────────────────────────────────────

type SupplierRow = Omit<Supplier, 'is_active'> & { is_active: number };

const presentSupplier = (row: SupplierRow): Supplier => ({ ...row, is_active: !!row.is_active });

const readSupplier = (id: unknown): Supplier => {
  const row = typeof id === 'string'
    ? getDatabase().prepare('SELECT * FROM suppliers WHERE id = ?').get(id) as SupplierRow | undefined : undefined;
  return row ? presentSupplier(row) : fail('Supplier not found', 404);
};

export function listSuppliers(): SupplierList {
  const rows = getDatabase().prepare('SELECT * FROM suppliers ORDER BY name COLLATE NOCASE, id').all() as SupplierRow[];
  return { suppliers: rows.map(presentSupplier) };
}

/** What was sent, over what the supplier has now. */
function supplierFields(input: unknown, old?: Supplier) {
  const body = object(input);
  const name = body.name === undefined ? old?.name : text(body.name, 'Name', STOCK_LIMITS.maxName);
  if (!name) fail('A name is required');
  if (body.is_active !== undefined && typeof body.is_active !== 'boolean') fail('is_active must be true or false');
  return {
    name: name as string,
    phone: body.phone === undefined ? old?.phone ?? null : text(body.phone, 'Phone', STOCK_LIMITS.maxPhone),
    note: body.note === undefined ? old?.note ?? null : text(body.note, 'Note', STOCK_LIMITS.maxNote),
    is_active: (body.is_active ?? old?.is_active ?? true) ? 1 : 0,
  };
}

export function createSupplier(input: unknown): SupplierResponse {
  const id = randomUUID();
  getDatabase().prepare(`INSERT INTO suppliers (id, name, phone, note, is_active, created_at, updated_at)
    VALUES (@id, @name, @phone, @note, @is_active, @at, @at)`).run({ id, ...supplierFields(input), at: now() });
  return { supplier: readSupplier(id) };
}

export function updateSupplier(id: string, input: unknown): SupplierResponse {
  withTxn(() => {
    getDatabase().prepare(`UPDATE suppliers SET name = @name, phone = @phone, note = @note, is_active = @is_active,
      updated_at = @at WHERE id = @id`).run({ id, ...supplierFields(input, readSupplier(id)), at: now() });
  });
  return { supplier: readSupplier(id) };
}

// ── Purchases ────────────────────────────────────────────────────────────────

const SELECT = `SELECT p.id, p.number, p.supplier_id, s.name AS supplier_name, p.invoice_number, p.date, p.note, p.total,
    p.status, (SELECT COUNT(*) FROM stock_purchase_lines l WHERE l.purchase_id = p.id) AS line_count,
    p.created_by, c.name AS by_name, p.created_at, p.undone_by, u.name AS undone_by_name, p.undone_at
  FROM stock_purchases p
  LEFT JOIN suppliers s ON s.id = p.supplier_id
  LEFT JOIN users c ON c.id = p.created_by
  LEFT JOIN users u ON u.id = p.undone_by`;

function readPurchase(id: string): Purchase {
  const db = getDatabase();
  const row = (db.prepare(`${SELECT} WHERE p.id = ?`).get(id) as PurchaseSummary | undefined) ?? fail('Purchase not found', 404);
  const { fractionDigits } = storeContext();
  const lines = db.prepare(`SELECT id, product_id, product_name, quantity, unit_cost FROM stock_purchase_lines
    WHERE purchase_id = ? ORDER BY rowid`).all(id) as Omit<PurchaseLine, 'amount'>[];
  return {
    ...row,
    lines: lines.map((line) => ({ ...line, amount: roundMoney(new Decimal(line.quantity).mul(line.unit_cost), fractionDigits) })),
  };
}

export const getPurchase = (id: string): PurchaseResponse => ({ purchase: readPurchase(id) });

export function listPurchases(query: Record<string, unknown>): PurchaseList {
  const parts: string[] = [];
  const values: string[] = [];
  const add = (part: string, value: string) => { parts.push(part); values.push(value); };
  const given = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '');
  if (given('from')) add('p.date >= ?', readDate(given('from')));
  if (given('to')) add('p.date <= ?', readDate(given('to')));
  if (given('supplier_id')) add('p.supplier_id = ?', given('supplier_id'));
  const purchases = getDatabase().prepare(`${SELECT} ${parts.length ? `WHERE ${parts.join(' AND ')}` : ''}
    ORDER BY p.date DESC, p.number DESC`).all(...values) as PurchaseSummary[];
  return { purchases };
}

/** Such as PUR-270102-0001, a series for each business day. */
function nextNumber(): string {
  const series = `PUR-${storeContext().today.replace(/-/g, '').slice(2)}-`;
  const { last } = getDatabase().prepare('SELECT MAX(CAST(substr(number, ?) AS INTEGER)) AS last FROM stock_purchases WHERE number LIKE ?')
    .get(series.length + 1, `${series}%`) as { last: number | null };
  return series + String((last ?? 0) + 1).padStart(4, '0');
}

function readLines(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > STOCK_LIMITS.maxLines) {
    return fail(`A purchase has 1 to ${STOCK_LIMITS.maxLines} lines`);
  }
  return (value as unknown[]).map((entry) => {
    const line = object(entry);
    const product = readStocked(line.product_id);
    const quantity = readQuantity(line.quantity, 'Quantity');
    if (!quantity) fail('Quantity must be more than zero');
    const cost = line.unit_cost;
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0 || cost > STOCK_LIMITS.maxCost) {
      fail(`Cost must be a number from 0 to ${STOCK_LIMITS.maxCost}`);
    }
    return { product, quantity, unit_cost: roundMoney(cost as number) };
  });
}

function readHeader(body: any) {
  const date = readDate(body.date);
  if (date > storeContext().today) fail('The date cannot be in the future');
  let supplierId: string | null = null;
  if (body.supplier_id !== undefined && body.supplier_id !== null) {
    const supplier = readSupplier(body.supplier_id);
    if (!supplier.is_active) fail('This supplier is hidden', 409);
    supplierId = supplier.id;
  }
  return {
    date,
    supplier_id: supplierId,
    invoice_number: text(body.invoice_number, 'Invoice number', STOCK_LIMITS.maxInvoiceNumber),
    note: text(body.note, 'Note', STOCK_LIMITS.maxNote),
  };
}

export function createPurchase(input: unknown, userId: string): PurchaseResponse {
  const body = object(input);
  const requestId: unknown = body.client_request_id;
  if (typeof requestId !== 'string' || !/^[\w-]{1,64}$/.test(requestId)) fail('Invalid request id');

  return withTxn(() => {
    const db = getDatabase();
    const sent = db.prepare('SELECT id FROM stock_purchases WHERE client_request_id = ?').get(requestId) as { id: string } | undefined;
    if (sent) return getPurchase(sent.id);

    const header = readHeader(body);
    const lines = readLines(body.lines);
    const total = lines.reduce((sum, line) => sum.plus(roundMoney(new Decimal(line.quantity).mul(line.unit_cost))), new Decimal(0));
    const id = randomUUID();
    db.prepare(`INSERT INTO stock_purchases (id, number, supplier_id, invoice_number, date, note, total, client_request_id,
        created_by, created_at)
      VALUES (@id, @number, @supplier_id, @invoice_number, @date, @note, @total, @requestId, @userId, @at)`)
      .run({ id, number: nextNumber(), ...header, total: roundMoney(total), requestId, userId, at: now() });

    const insert = db.prepare(`INSERT INTO stock_purchase_lines (id, purchase_id, product_id, product_name, quantity, unit_cost)
      VALUES (?, ?, ?, ?, ?, ?)`);
    const setCost = db.prepare('UPDATE products SET cost = ?, updated_at = ? WHERE id = ?');
    for (const { product, quantity, unit_cost } of lines) {
      insert.run(randomUUID(), id, product.id, product.name, quantity, unit_cost);
      setCost.run(unit_cost, now(), product.id);
      moveStock({ productId: product.id, change: quantity, reason: 'purchase', unitCost: unit_cost, purchaseId: id, userId });
    }
    return getPurchase(id);
  });
}

export function undoPurchase(id: string, userId: string): PurchaseResponse {
  return withTxn(() => {
    const purchase = readPurchase(id);
    if (purchase.status === 'undone') fail('This purchase has already been undone', 409);

    const short = new Map<string, string>();
    for (const line of purchase.lines) {
      const done = moveStock({
        productId: line.product_id, change: roundQuantity(-line.quantity), reason: 'purchase_undone', unitCost: line.unit_cost,
        purchaseId: id, userId,
      });
      if (!done) short.set(line.product_id, line.product_name);
    }
    // Throwing takes back the lines that did go out.
    if (short.size) throw notEnough([...short].map(([productId, name]) => ({ id: productId, name })));

    getDatabase().prepare("UPDATE stock_purchases SET status = 'undone', undone_by = ?, undone_at = ? WHERE id = ?")
      .run(userId, now(), id);
    audit({ userId, action: 'stock.purchase_undone', entity: 'stock_purchase', entityId: id, amount: purchase.total });
    return getPurchase(id);
  });
}
