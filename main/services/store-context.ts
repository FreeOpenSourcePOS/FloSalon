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

/**
 * The next number in the business day's series. Call it where the row is inserted. `earlier` is a series the same day
 * may already have numbers in, so that counting carries on from them.
 */
function nextNumber(prefix: string, table: 'orders' | 'bills', column: string, day: string, earlier?: string): string {
  const series = `${prefix}-${day}-`;
  const last = [series, ...(earlier ? [`${prefix}-${earlier}-`] : [])].map((start) => (getDatabase()
    .prepare(`SELECT MAX(CAST(substr(${column}, ?) AS INTEGER)) AS n FROM ${table} WHERE ${column} LIKE ?`)
    .get(start.length + 1, `${start}%`) as { n: number | null }).n ?? 0);
  return series + String(Math.max(...last) + 1).padStart(4, '0');
}

const businessDay = () => storeContext().today.replace(/-/g, '');

/** Such as TKT-20261230-0001. */
export const generateOrderNumber = () => nextNumber('TKT', 'orders', 'order_number', businessDay());

/**
 * Such as INV-261230-0001. An invoice number may have 16 characters at most (CGST rule 46(b)), so the year has two
 * digits: 15 characters, and 16 past 9999. Bills numbered with four year digits keep their numbers.
 */
export const generateBillNumber = () => {
  const day = businessDay();
  return nextNumber('INV', 'bills', 'bill_number', day.slice(2), day);
};
