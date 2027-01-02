/**
 * Stock (docs/design/stock-reports-phones.md 1). moveStock() is the only code that changes a product's quantity,
 * and it writes the row that says why, so the rows of a product always add up to its quantity.
 */
import Decimal from 'decimal.js';
import {
  ADJUST_REASONS, STOCK_LIMITS, STOCK_REASONS,
  type AdjustReason, type AdjustResponse, type StockItem, type StockList, type StockMove, type StockMoveList, type StockReason,
} from '../../shared/stock-types';
import { getDatabase, now, withTxn } from '../db';
import { audit } from './audit';
import { readDate } from './client-messages';
import { storeContext } from './store-context';
import { object, text } from './visit-draft';
import { BookingError, fail } from './visit-errors';

/** Quantities have up to 3 decimals; rounding keeps 0.1 + 0.2 from leaving dust. */
export const roundQuantity = (value: number | Decimal): number => new Decimal(value).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toNumber();

export const roundMoney = (value: number | Decimal, digits = storeContext().fractionDigits): number =>
  new Decimal(value).toDecimalPlaces(digits, Decimal.ROUND_HALF_UP).toNumber();

export interface StockChange {
  productId: string;
  /** Signed. */
  change: number;
  reason: StockReason;
  userId?: string | null;
  note?: string | null;
  /** Of one; the product's own cost when left out. */
  unitCost?: number;
  orderId?: number | bigint | string | null;
  refundId?: number | null;
  purchaseId?: string | null;
  countId?: string | null;
}

/**
 * Changes what is on hand and records why. False, with nothing written, when taking out would leave less than
 * nothing. Does not ask whether the product is tracked; the caller does. Call inside a transaction.
 */
export function moveStock(move: StockChange): boolean {
  const db = getDatabase();
  const change = roundQuantity(move.change);
  if (change === 0) return true;
  // Checked and changed in one statement, so that nothing can be taken twice.
  const after = db.prepare(`UPDATE products SET stock_quantity = ROUND(COALESCE(stock_quantity, 0) + @change, 3), updated_at = @at
    WHERE id = @id AND (@change > 0 OR ROUND(COALESCE(stock_quantity, 0) + @change, 3) >= 0)
    RETURNING stock_quantity AS balance, cost`).get({ id: move.productId, change, at: now() }) as
    { balance: number; cost: number | null } | undefined;
  if (!after) return false;
  db.prepare(`INSERT INTO stock_moves (product_id, quantity, balance, reason, unit_cost, order_id, refund_id, purchase_id,
      count_id, note, business_date, at, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    move.productId, change, after.balance, move.reason, move.unitCost ?? after.cost, move.orderId ?? null,
    move.refundId ?? null, move.purchaseId ?? null, move.countId ?? null, move.note ?? null, storeContext().today, now(),
    move.userId ?? null,
  );
  return true;
}

/** The products whose stock is counted and shown. */
export const STOCKED = "p.kind = 'retail' AND p.track_inventory = 1 AND p.sells IS NULL AND p.deleted_at IS NULL";

export interface StockedProduct {
  id: string;
  name: string;
  quantity: number;
  cost: number;
}

export function readStocked(id: unknown): StockedProduct {
  const row = typeof id === 'string' ? getDatabase().prepare(`SELECT p.id, p.name, COALESCE(p.stock_quantity, 0) AS quantity,
    COALESCE(p.cost, 0) AS cost FROM products p WHERE p.id = ? AND ${STOCKED}`).get(id) as StockedProduct | undefined : undefined;
  return row ?? fail('Product not found, or its stock is not tracked', 404);
}

/** A quantity from a request, 0 or more unless `signed`. */
export function readQuantity(value: unknown, name: string, signed = false): number {
  const max = STOCK_LIMITS.maxQuantity;
  if (typeof value !== 'number' || !Number.isFinite(value) || value > max || value < (signed ? -max : 0)) {
    return fail(`${name} must be a number from ${signed ? -max : 0} to ${max}`);
  }
  return roundQuantity(value);
}

export const notEnough = (products: { id: string; name: string }[]) => new BookingError(
  { code: 'not_enough', products }, `There is not that much left of ${products.map((product) => product.name).join(', ')}`);

// ── Lists ────────────────────────────────────────────────────────────────────

type ItemRow = Omit<StockItem, 'is_active' | 'low' | 'value'> & { is_active: number };

function items(id?: string): StockItem[] {
  const { fractionDigits } = storeContext();
  const rows = getDatabase().prepare(`SELECT p.id, p.name, p.sku, p.category_id, c.name AS category_name, p.is_active,
      COALESCE(p.stock_quantity, 0) AS quantity, COALESCE(p.low_stock_threshold, 0) AS low_stock_threshold,
      COALESCE(p.cost, 0) AS cost
    FROM products p LEFT JOIN categories c ON c.id = p.category_id
    WHERE ${STOCKED} AND (@id IS NULL OR p.id = @id) ORDER BY p.name COLLATE NOCASE, p.id`).all({ id: id ?? null }) as ItemRow[];
  return rows.map((row) => ({
    ...row,
    is_active: !!row.is_active,
    low: row.quantity <= row.low_stock_threshold,
    value: roundMoney(new Decimal(row.quantity).mul(row.cost), fractionDigits),
  }));
}

export function listStock(): StockList {
  const products = items();
  return {
    products,
    low: products.filter((product) => product.low).length,
    value: roundMoney(products.reduce((sum, product) => sum.plus(product.value), new Decimal(0))),
  };
}

/** The newest ones for the screen, or with `all` every one, for the file. */
export function listMoves(query: Record<string, unknown>): StockMoveList {
  const parts: string[] = [];
  const values: string[] = [];
  const add = (part: string, value: string) => { parts.push(part); values.push(value); };
  const given = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '');
  const all = given('all') === '1';
  if (given('product_id')) add('m.product_id = ?', given('product_id'));
  if (given('reason')) {
    if (!(STOCK_REASONS as readonly string[]).includes(given('reason'))) fail('Unknown reason');
    add('m.reason = ?', given('reason'));
  }
  if (given('from')) add('m.business_date >= ?', readDate(given('from')));
  if (given('to')) add('m.business_date <= ?', readDate(given('to')));

  const rows = getDatabase().prepare(`SELECT m.id, m.product_id, COALESCE(p.name, '') AS product_name, m.quantity, m.balance,
      m.reason, m.unit_cost, m.order_id, o.order_number, m.refund_id, r.number AS refund_number, m.purchase_id,
      s.number AS purchase_number, m.count_id, m.note, m.business_date, m.at, m.created_by, u.name AS by_name
    FROM stock_moves m
    LEFT JOIN products p ON p.id = m.product_id
    LEFT JOIN orders o ON o.id = m.order_id
    LEFT JOIN refunds r ON r.id = m.refund_id
    LEFT JOIN stock_purchases s ON s.id = m.purchase_id
    LEFT JOIN users u ON u.id = m.created_by
    ${parts.length ? `WHERE ${parts.join(' AND ')}` : ''}
    ORDER BY m.id DESC${all ? '' : ` LIMIT ${STOCK_LIMITS.maxMoves + 1}`}`).all(...values) as StockMove[];
  if (all) return { moves: rows, more: false };
  return { moves: rows.slice(0, STOCK_LIMITS.maxMoves), more: rows.length > STOCK_LIMITS.maxMoves };
}

// ── Change stock ─────────────────────────────────────────────────────────────

const AUDITED = { used: 'stock.used', damaged: 'stock.damaged', adjust: 'stock.adjusted' } as const;

export function adjustStock(input: unknown, userId: string): AdjustResponse {
  const body = object(input);
  const reason = body.reason as AdjustReason;
  if (!ADJUST_REASONS.includes(reason)) fail('Choose why the stock changes');
  const note = text(body.note, 'Note', STOCK_LIMITS.maxNote);
  const sent = (value: unknown) => value !== undefined && value !== null;
  if (sent(body.change) === sent(body.quantity)) fail('Give either the change or the new quantity');

  return withTxn(() => {
    const product = readStocked(body.product_id);
    const change = sent(body.change)
      ? readQuantity(body.change, 'Change', true)
      : roundQuantity(new Decimal(readQuantity(body.quantity, 'Quantity')).minus(product.quantity));
    if (change === 0) fail('That changes nothing');
    if (reason !== 'adjust' && change > 0) fail('This can only take stock out');
    if (!moveStock({ productId: product.id, change, reason, userId, note })) throw notEnough([product]);
    const [after] = items(product.id);
    audit({
      userId, action: AUDITED[reason], entity: 'product', entityId: product.id, reason: note,
      before: { name: product.name, quantity: product.quantity }, after: { name: product.name, quantity: after.quantity },
    });
    return { product: after };
  });
}
