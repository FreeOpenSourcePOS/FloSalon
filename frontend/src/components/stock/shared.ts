/** What the tabs of the stock page share. */
import type { CsvCell } from '@shared/csv';
import type { StockReason, StockRefusal } from '@shared/stock-types';
import axios from 'axios';
import { useEffect, useRef } from 'react';
import { useTranslations } from 'use-intl';
import { getCurrencyFractionDigits } from '@/lib/countries';
import { downloadCsv } from '@/lib/download-csv';
import { useAuthStore } from '@/store/auth';

/** False once the component is gone, for what comes back after that. */
export function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  return alive;
}

export function refusalOf(error: unknown): StockRefusal | null {
  const data = axios.isAxiosError(error) ? error.response?.data as Partial<StockRefusal> | undefined : undefined;
  return data?.code ? data as StockRefusal : null;
}

export const namesOf = (refusal: StockRefusal) => (refusal.products ?? []).map((product) => product.name).join(', ');

export function useReasonNames(): Record<StockReason, string> {
  const t = useTranslations('stock');
  return {
    opening: t('reasonOpening'), sale: t('reasonSale'), sale_undone: t('reasonSaleUndone'), refund: t('reasonRefund'),
    purchase: t('reasonPurchase'), purchase_undone: t('purchaseUndone'), count: t('reasonCount'), used: t('reasonUsed'),
    damaged: t('reasonDamaged'), adjust: t('reasonAdjust'),
  };
}

/** For "Download CSV": money as plain numbers, with the currency in the column's title. */
export function useStockFile() {
  const currency = useAuthStore((state) => state.tenant?.currency || '');
  const decimals = getCurrencyFractionDigits(currency);
  return {
    heading: (label: string) => `${label} (${currency})`,
    amount: (value: number): CsvCell => ({ value, decimals }),
    save: (name: string, rows: CsvCell[][]) => downloadCsv(`flosalon-${name}-${new Date().toISOString().slice(0, 10)}.csv`, rows),
  };
}

/** After a dialog opened from a menu closes, the focus would be lost with the menu. */
export const focusLater = (id: string) => setTimeout(() => document.getElementById(id)?.focus(), 50);
