import type { Approval } from '../../shared/money-types';
import { getDatabase, now, withTxn } from '../db';
import { audit } from './audit';
import {
  allowReduction, discountReason, insertOrderItems, OrderInputError, recalculateOrder, recordDiscount, reductionPercent, repriceItem, returnStock,
} from './order-totals';
import { cancelLine } from './prepaid-ticket';
import { generateOrderNumber } from './store-context';

export interface NewOrder {
  userId: string;
  customerId?: unknown;
  stylistId?: unknown;
  specialInstructions?: unknown;
  items: unknown;
  /** Prices agreed when the services were booked, one per item. Never take these from a request. */
  agreedPrices?: (number | undefined)[];
  /** Why the items carry a discount, and who approved one above the person's limit. */
  discountReason?: unknown;
  approval?: Approval;
}

const discounted = (items: unknown): boolean => Array.isArray(items) && items.some((item) => Number(item?.discount_amount) > 0);

const orderRow = (orderId: number | bigint | string): any => getDatabase().prepare('SELECT * FROM orders WHERE id = ?').get(orderId);

export const isPaid = (orderId: unknown): boolean =>
  !!getDatabase().prepare("SELECT 1 FROM bills WHERE order_id = ? AND payment_status = 'paid'").get(orderId);

export const hasPayments = (orderId: unknown): boolean =>
  !!getDatabase().prepare("SELECT 1 FROM bills WHERE order_id = ? AND (payment_status = 'paid' OR paid_amount > 0)").get(orderId);

/** Returns the stock and closes the ticket. Call inside a transaction, after checking `hasPayments`. */
export function cancelTicket(orderId: unknown, userId: string, reason: string | null, at: string): void {
  const db = getDatabase();
  const { total } = orderRow(orderId as number);
  audit({ userId, action: 'ticket.cancelled', entity: 'order', entityId: Number(orderId), amount: total, reason });
  // Items cancelled one by one have already gone back to stock.
  const items = db.prepare("SELECT id, product_id, quantity FROM order_items WHERE order_id = ? AND status != 'cancelled'")
    .all(orderId) as { id: number; product_id: string; quantity: number }[];
  for (const item of items) {
    returnStock(item.product_id, item.quantity, { orderId: Number(orderId), userId });
    cancelLine(item.id, userId);
  }
  db.prepare("UPDATE orders SET status = 'cancelled', cancelled_at = ?, cancellation_reason = ?, updated_at = ? WHERE id = ?")
    .run(at, reason, at, orderId);
}

/** The only place a ticket is created: number, items, stock, tax and totals, all or nothing. */
export function createOrder(order: NewOrder): any {
  return withTxn(() => {
    const { lastInsertRowid: orderId } = getDatabase().prepare(`
      INSERT INTO orders (order_number, customer_id, user_id, stylist_id, special_instructions, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(generateOrderNumber(), order.customerId || null, order.userId, order.stylistId || null, order.specialInstructions || null, now(), now());
    insertOrderItems(orderId, order.items, {
      customerId: order.customerId, stylistId: order.stylistId, isNewOrder: true, agreedPrices: order.agreedPrices, userId: order.userId,
    });
    const totalled = recalculateOrder(orderId);
    if (!discounted(order.items)) return totalled;
    recordDiscount(orderId, order.userId, 0, { reason: discountReason(order.userId, order.discountReason), approval: order.approval });
    return orderRow(orderId);
  });
}

/** More items on an open ticket, under the same discount rules. Call inside a transaction. */
export function addItems(order: { id: number; customer_id: string | null }, userId: string, body: any): any {
  const before = reductionPercent(order.id);
  insertOrderItems(order.id, body.items, { customerId: order.customer_id, stylistId: body.stylist_id, isNewOrder: false, userId });
  const totalled = recalculateOrder(order.id);
  if (!discounted(body.items)) return totalled;
  recordDiscount(order.id, userId, before, { reason: discountReason(userId, body.discount_reason), approval: body.approval });
  return orderRow(order.id);
}

/** A new unit price for one item of an unpaid ticket. Lowering it counts against the discount limit. */
export function changePrice(orderId: string, itemId: string, userId: string, body: any): any {
  return withTxn(() => {
    const { status } = orderRow(orderId);
    if (['completed', 'cancelled'].includes(status)) throw new OrderInputError(`This order is ${status}`, 409);
    if (isPaid(orderId)) throw new OrderInputError('This order is already paid', 409);
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
    if (!reason) throw new OrderInputError('A reason is required');

    const before = reductionPercent(orderId);
    const price = repriceItem(orderId, itemId, body.price);
    recalculateOrder(orderId);
    const approvedBy = allowReduction(orderId, userId, before, body.approval);
    getDatabase().prepare('UPDATE order_items SET price_reason = ?, price_changed_by = ?, price_approved_by = ? WHERE id = ?')
      .run(reason, userId, approvedBy, itemId);
    audit({
      userId, action: 'price.changed', entity: 'order_item', entityId: Number(itemId), amount: price.after, reason, approvedBy,
      before: { price: price.before }, after: { price: price.after },
    });
    return orderRow(orderId);
  });
}
