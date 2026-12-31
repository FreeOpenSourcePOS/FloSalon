/**
 * What someone without `records.view-all` (a stylist) may read: the tickets and bills they work on or
 * created, and for the customers on those tickets and their own appointments only what the work needs.
 * Name and phone say who is in the chair and let a bill be shared; notes carry allergies and
 * formulas. Contact details beyond that, spending, loyalty and wallet stay with the counter.
 */
import { getDatabase } from '../db';
import { hasPermission } from './authorization';

export const seesAll = (userId: string): boolean => hasPermission(userId, 'records.view-all');

/** A condition on `orders` (named `table`); bind the user's id to each of its three placeholders. */
export const ownOrder = (table = 'orders') => `(${table}.user_id = ? OR ${table}.stylist_id = ?
  OR EXISTS (SELECT 1 FROM order_items mine WHERE mine.order_id = ${table}.id AND mine.performed_by_user_id = ?))`;

export function canSeeOrder(userId: string, orderId: unknown): boolean {
  return seesAll(userId)
    || !!getDatabase().prepare(`SELECT 1 FROM orders WHERE id = ? AND ${ownOrder()}`).get(orderId, userId, userId, userId);
}

/** A customer on one of their tickets or appointments. */
export function canSeeCustomer(userId: string, customerId: unknown): boolean {
  return seesAll(userId) || !!getDatabase().prepare(`
    SELECT 1 WHERE EXISTS (SELECT 1 FROM orders WHERE customer_id = ? AND ${ownOrder()})
      OR EXISTS (SELECT 1 FROM appointments WHERE customer_id = ? AND staff_id = ?)
  `).get(customerId, userId, userId, userId, customerId, userId);
}

export function customerFor(userId: string, customer: any): any {
  if (!customer || seesAll(userId)) return customer ?? null;
  const { id, name, phone, notes } = customer;
  return { id, name, phone, notes };
}

/** Payment references and notes are for whoever takes the money. */
export function billFor(userId: string, bill: any): any {
  if (!bill || seesAll(userId)) return bill;
  const { payment_details: _details, ...rest } = bill;
  return rest;
}
