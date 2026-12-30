import { businessDateForInstant, dayBoundsInTimezone } from '../../shared/business-date';
import { resolveRegionalSnapshot } from '../countries';
import { getAllSettings, getDatabase, tenantBusinessDayStartTime } from '../db';
import type { SalesWindowContext } from './sales-dataset';

export function storeContext(): SalesWindowContext & { today: string } {
  const settings = getAllSettings();
  const region = resolveRegionalSnapshot({
    country: settings.country,
    currency: settings.currency,
    timezone: settings.timezone?.trim(),
  });
  const businessDayStart = tenantBusinessDayStartTime();
  return {
    timezone: region.timezone,
    businessDayStart,
    fractionDigits: region.currencyFractionDigits ?? 2,
    today: businessDateForInstant({ instant: new Date(), timezone: region.timezone, startTime: businessDayStart }),
  };
}

/** `[start, end)` of the current business day, in UTC. */
export function todayBounds(): [string, string] {
  const ctx = storeContext();
  return dayBoundsInTimezone(ctx.today, ctx.timezone, ctx.businessDayStart);
}

/** The next number in the business day's series, such as INV-20261230-0001. Call it where the row is inserted. */
function nextNumber(prefix: string, table: 'orders' | 'bills', column: string): string {
  const series = `${prefix}-${storeContext().today.replace(/-/g, '')}-`;
  const last = getDatabase()
    .prepare(`SELECT MAX(CAST(substr(${column}, ?) AS INTEGER)) AS n FROM ${table} WHERE ${column} LIKE ?`)
    .get(series.length + 1, `${series}%`) as { n: number | null };
  return series + String((last.n ?? 0) + 1).padStart(4, '0');
}

export const generateOrderNumber = () => nextNumber('TKT', 'orders', 'order_number');
export const generateBillNumber = () => nextNumber('INV', 'bills', 'bill_number');
