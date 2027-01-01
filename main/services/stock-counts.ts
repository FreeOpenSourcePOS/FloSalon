/**
 * Stock counts (docs/design/stock-reports-phones.md 1). A counted product keeps what was expected at that moment,
 * and finishing applies the difference, so that selling goes on during a count.
 */
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import {
  STOCK_LIMITS,
  type CountLine, type CountLineResponse, type CountList, type CountResponse, type StockCount, type StockCountDetail,
} from '../../shared/stock-types';
import { getDatabase, now, withTxn } from '../db';
import { audit } from './audit';
import { moveStock, readQuantity, readStocked, roundMoney, roundQuantity, STOCKED } from './stock';
import { storeContext } from './store-context';
import { object, text } from './visit-draft';
import { BookingError, fail } from './visit-errors';

const SELECT = `SELECT k.id, k.category_id, c.name AS category_name, k.status, k.note,
    (SELECT COUNT(*) FROM stock_count_lines l WHERE l.count_id = k.id) AS counted,
    k.created_by, a.name AS by_name, k.created_at, k.finished_by, f.name AS finished_by_name, k.finished_at
  FROM stock_counts k
  LEFT JOIN categories c ON c.id = k.category_id
  LEFT JOIN users a ON a.id = k.created_by
  LEFT JOIN users f ON f.id = k.finished_by`;

const readCount = (id: string): StockCount =>
  (getDatabase().prepare(`${SELECT} WHERE k.id = ?`).get(id) as StockCount | undefined) ?? fail('Count not found', 404);

function requireOpen(id: string): StockCount {
  const count = readCount(id);
  if (count.status !== 'open') fail('This count is closed', 409);
  return count;
}

export function listCounts(): CountList {
  return { counts: getDatabase().prepare(`${SELECT} ORDER BY k.created_at DESC, k.rowid DESC`).all() as StockCount[] };
}

interface LineRow {
  product_id: string;
  product_name: string;
  sku: string | null;
  quantity: number;
  cost: number;
  counted: number | null;
  expected: number | null;
  counted_by: string | null;
  by_name: string | null;
  counted_at: string | null;
  /** Of a finished count: what was applied, and at what cost. */
  moved: number | null;
  moved_cost: number | null;
}

const LINE = `l.counted, l.expected, l.counted_by, u.name AS by_name, l.counted_at`;

/** A category with all below it. */
const CATEGORIES = `WITH RECURSIVE tree(id) AS (
    SELECT @category UNION SELECT c.id FROM categories c JOIN tree ON c.parent_id = tree.id)`;

/** Every product an open count covers, and those counted that have since moved to another category. */
function openRows(count: StockCount, productId?: string): LineRow[] {
  return getDatabase().prepare(`${CATEGORIES}
    SELECT p.id AS product_id, p.name AS product_name, p.sku, COALESCE(p.stock_quantity, 0) AS quantity,
      COALESCE(p.cost, 0) AS cost, ${LINE}, NULL AS moved, NULL AS moved_cost
    FROM products p
    LEFT JOIN stock_count_lines l ON l.count_id = @id AND l.product_id = p.id
    LEFT JOIN users u ON u.id = l.counted_by
    WHERE ${STOCKED} AND (@product IS NULL OR p.id = @product)
      AND (@category IS NULL OR p.category_id IN (SELECT id FROM tree) OR l.count_id IS NOT NULL)
    ORDER BY p.name COLLATE NOCASE, p.id`)
    .all({ id: count.id, category: count.category_id, product: productId ?? null }) as LineRow[];
}

function closedRows(count: StockCount): LineRow[] {
  return getDatabase().prepare(`SELECT l.product_id, l.product_name, p.sku, COALESCE(p.stock_quantity, 0) AS quantity,
      COALESCE(p.cost, 0) AS cost, ${LINE}, m.quantity AS moved, m.unit_cost AS moved_cost
    FROM stock_count_lines l
    LEFT JOIN products p ON p.id = l.product_id
    LEFT JOIN users u ON u.id = l.counted_by
    LEFT JOIN stock_moves m ON m.count_id = l.count_id AND m.product_id = l.product_id
    WHERE l.count_id = ? ORDER BY l.product_name COLLATE NOCASE, l.product_id`).all(count.id) as LineRow[];
}

function presentLines(count: StockCount, rows: LineRow[]): CountLine[] {
  const { fractionDigits } = storeContext();
  return rows.map(({ cost, moved, moved_cost, ...row }) => {
    const difference = row.counted === null ? null : roundQuantity(new Decimal(row.counted).minus(row.expected!));
    let value: number | null = null;
    if (difference !== null) {
      const [quantity, of] = count.status === 'finished' ? [moved ?? 0, moved_cost ?? 0] : [difference, cost];
      value = roundMoney(new Decimal(quantity).mul(of), fractionDigits);
    }
    return { ...row, difference, value };
  });
}

function detail(id: string): StockCountDetail {
  const count = readCount(id);
  const lines = presentLines(count, count.status === 'open' ? openRows(count) : closedRows(count));
  return { ...count, lines, value: roundMoney(lines.reduce((sum, line) => sum.plus(line.value ?? 0), new Decimal(0))) };
}

export const getCount = (id: string): CountResponse => ({ count: detail(id) });

export function startCount(input: unknown, userId: string): CountResponse {
  const body = object(input);
  const categoryId: unknown = body.category_id ?? null;
  const note = text(body.note, 'Note', STOCK_LIMITS.maxNote);
  const id = randomUUID();
  return withTxn(() => {
    const db = getDatabase();
    if (categoryId !== null && (typeof categoryId !== 'string'
      || !db.prepare('SELECT 1 FROM categories WHERE id = ? AND deleted_at IS NULL').get(categoryId))) fail('Category not found', 404);
    const open = db.prepare("SELECT id FROM stock_counts WHERE status = 'open'").get() as { id: string } | undefined;
    if (open) throw new BookingError({ code: 'count_open', count_id: open.id }, 'A count is already open');
    db.prepare('INSERT INTO stock_counts (id, category_id, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, categoryId, note, userId, now());
    return getCount(id);
  });
}

export function setCountLine(id: string, productId: string, input: unknown, userId: string): CountLineResponse {
  const sent = object(input).counted;
  if (sent === undefined) fail('Give the number counted, or null');
  const counted = sent === null ? null : readQuantity(sent, 'Counted');
  const { seen } = object(input);
  if (seen !== null && typeof seen !== 'string') fail('Give when the number you saw was counted, or null');
  return withTxn(() => {
    const db = getDatabase();
    const count = requireOpen(id);
    const product = readStocked(productId);
    if (!openRows(count, productId).length) fail('This product is not part of the count', 409);
    const line = () => openRows(count, productId);
    // Saving takes the stock of this moment as expected, so a number from before someone else's would count a sale twice.
    if (line()[0].counted_at !== seen) throw new BookingError({ code: 'count_changed' }, 'Someone else counted this product');
    if (counted === null) {
      // Looked up first: one moved out of the category is part of the count only through its line.
      const [before] = presentLines(count, line());
      db.prepare('DELETE FROM stock_count_lines WHERE count_id = ? AND product_id = ?').run(id, productId);
      return { line: { ...before, counted: null, expected: null, difference: null, value: null, counted_by: null, by_name: null, counted_at: null } };
    }
    db.prepare(`INSERT INTO stock_count_lines (count_id, product_id, product_name, expected, counted, counted_by, counted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (count_id, product_id) DO UPDATE SET product_name = excluded.product_name, expected = excluded.expected,
        counted = excluded.counted, counted_by = excluded.counted_by, counted_at = excluded.counted_at`)
      .run(id, productId, product.name, roundQuantity(product.quantity), counted, userId, now());
    return { line: presentLines(count, line())[0] };
  });
}

export function finishCount(id: string, userId: string): CountResponse {
  return withTxn(() => {
    const db = getDatabase();
    const count = requireOpen(id);
    // One deleted or no longer tracked since it was counted is left as it is.
    const lines = presentLines(count, openRows(count)).filter((line) => line.difference !== null);
    const recount: { id: string; name: string }[] = [];
    for (const line of lines) {
      if (!moveStock({ productId: line.product_id, change: line.difference!, reason: 'count', countId: id, userId })) {
        recount.push({ id: line.product_id, name: line.product_name });
      }
    }
    if (recount.length) {
      throw new BookingError({ code: 'recount', products: recount },
        `Count again: ${recount.map((product) => product.name).join(', ')}`);
    }
    db.prepare("UPDATE stock_counts SET status = 'finished', finished_by = ?, finished_at = ? WHERE id = ?").run(userId, now(), id);
    const finished = detail(id);
    audit({
      userId, action: 'stock.counted', entity: 'stock_count', entityId: id, amount: finished.value, reason: count.note,
      ...(count.category_name ? { after: { name: count.category_name } } : {}),
    });
    return { count: finished };
  });
}

export function cancelCount(id: string, userId: string): CountResponse {
  return withTxn(() => {
    requireOpen(id);
    getDatabase().prepare("UPDATE stock_counts SET status = 'cancelled', finished_by = ?, finished_at = ? WHERE id = ?")
      .run(userId, now(), id);
    return getCount(id);
  });
}
