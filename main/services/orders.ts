import { getDatabase, now, withTxn } from '../db';
import { insertOrderItems, recalculateOrder, returnStock } from './order-totals';
import { generateOrderNumber } from './store-context';

export interface NewOrder {
  userId: string;
  customerId?: unknown;
  stylistId?: unknown;
  specialInstructions?: unknown;
  items: unknown;
  /** Prices agreed when the services were booked, one per item. Never take these from a request. */
  agreedPrices?: (number | undefined)[];
}

export const isPaid = (orderId: unknown): boolean =>
  !!getDatabase().prepare("SELECT 1 FROM bills WHERE order_id = ? AND payment_status = 'paid'").get(orderId);

export const hasPayments = (orderId: unknown): boolean =>
  !!getDatabase().prepare("SELECT 1 FROM bills WHERE order_id = ? AND (payment_status = 'paid' OR paid_amount > 0)").get(orderId);

/** Returns the stock and closes the ticket. Call inside a transaction, after checking `hasPayments`. */
export function cancelTicket(orderId: unknown, reason: string | null, at: string): void {
  const db = getDatabase();
  // Items cancelled one by one have already gone back to stock.
  const items = db.prepare("SELECT product_id, quantity FROM order_items WHERE order_id = ? AND status != 'cancelled'")
    .all(orderId) as { product_id: string; quantity: number }[];
  for (const item of items) returnStock(item.product_id, item.quantity);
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
      customerId: order.customerId, stylistId: order.stylistId, isNewOrder: true, agreedPrices: order.agreedPrices,
    });
    return recalculateOrder(orderId);
  });
}
