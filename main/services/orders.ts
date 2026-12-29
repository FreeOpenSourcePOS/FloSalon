import { getDatabase, now, withTxn } from '../db';
import { insertOrderItems, recalculateOrder } from './order-totals';
import { generateOrderNumber } from './store-context';

export interface NewOrder {
  userId: string;
  customerId?: unknown;
  stylistId?: unknown;
  specialInstructions?: unknown;
  items: unknown;
  /** Prices agreed when the services were booked, one per item. Never take these from a request. */
  agreedPrices?: number[];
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
