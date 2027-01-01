/** What each line of an order came to, for refunds, points and commission (docs/design/money.md 0). */
import Decimal from 'decimal.js';
import { getCurrencyFractionDigits, resolveTenantCurrency } from '../countries';
import type { LineMoney } from '../../shared/money-types';
import { getDatabase, getSettingValue } from '../db';
import { shareDiscount } from './order-totals';
import { packagePaid } from './prepaid-ticket';

/** The lines that are not cancelled. */
export function lineMoney(orderId: number | string): LineMoney[] {
  const db = getDatabase();
  const digits = getCurrencyFractionDigits(resolveTenantCurrency(getSettingValue('currency') ?? undefined, getSettingValue('country') || 'IN'));
  const order = db.prepare('SELECT discount_amount FROM orders WHERE id = ?').get(orderId) as { discount_amount: number | null };
  const items = db.prepare(`SELECT id, subtotal, tax_amount, tax_type, tax_snapshot, total, prepaid_id, prepaid_group FROM order_items
    WHERE order_id = ? AND status != 'cancelled' ORDER BY id`).all(orderId) as any[];
  // Only used without a tax snapshot, whose figures already have the bill discount taken off. A bill discount does
  // not reach what a package pays.
  const open = items.map((item) => new Decimal(item.subtotal).minus(new Decimal(packagePaid(item)).div(10 ** digits)));
  const shares = shareDiscount(open, new Decimal(order.discount_amount || 0), digits);
  return items.map((item, index) => {
    const sold = item.tax_snapshot ? JSON.parse(item.tax_snapshot).line : undefined;
    const tax = new Decimal(sold ? sold.taxAmount : item.tax_amount || 0);
    const net = sold
      ? new Decimal(sold.taxableBase).plus(tax)
      : new Decimal(item.subtotal).minus(shares[index]).plus(item.tax_type === 'inclusive' ? 0 : tax);
    return { order_item_id: item.id, net: net.toNumber(), tax: tax.toNumber(), base: net.minus(tax).toNumber() };
  });
}
