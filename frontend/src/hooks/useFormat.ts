import { useMemo } from 'react';
import { formatCurrencyForTenant, formatDateForTenant, formatNumberForTenant, getCurrencyFractionDigits } from '@/lib/countries';
import { useAuthStore } from '@/store/auth';

/** The API sends ISO times and SQLite's 'YYYY-MM-DD HH:MM:SS', both UTC. */
export function parseTimestamp(value: string | number): Date {
  if (typeof value === 'number') return new Date(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T12:00:00Z`);
  return new Date(/^\d{4}-\d{2}-\d{2} [\d:.]+$/.test(value) ? `${value.replace(' ', 'T')}Z` : value);
}

/** Money, numbers and dates in the store's own locale, currency and time zone. */
export function useFormat() {
  const tenant = useAuthStore((state) => state.tenant);
  const country = tenant?.country || '';
  const currency = tenant?.currency || '';
  const timezone = tenant?.timezone || 'UTC';

  return useMemo(() => {
    const formatWhen = (value: string | number | null | undefined, options: Intl.DateTimeFormatOptions) => {
      // A plain calendar date must not move to another day in the store's time zone.
      const zone = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? 'UTC' : timezone;
      const date = value === null || value === undefined || value === '' ? null : parseTimestamp(value);
      if (!date || Number.isNaN(date.getTime())) return '—';
      return formatDateForTenant(date, country, zone, undefined, options);
    };
    const digits = getCurrencyFractionDigits(currency);
    return {
      money: (amount: number) => formatCurrencyForTenant(Number(amount) || 0, country, currency),
      number: (value: number) => formatNumberForTenant(Number(value) || 0, country),
      date: (value?: string | number | null) => formatWhen(value, { dateStyle: 'medium' }),
      /** With the day of the week. */
      fullDate: (value?: string | number | null) => formatWhen(value, { dateStyle: 'full' }),
      time: (value?: string | number | null) => formatWhen(value, { timeStyle: 'short' }),
      dateTime: (value?: string | number | null) => formatWhen(value, { dateStyle: 'medium', timeStyle: 'short' }),
      /** Smallest amount of the currency, for number inputs: 0.01 for USD, 1 for JPY. */
      moneyStep: (1 / 10 ** digits).toFixed(digits),
      roundMoney: (amount: number) => Math.round(amount * 10 ** digits) / 10 ** digits,
    };
  }, [country, currency, timezone]);
}
