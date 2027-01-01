import { useCallback } from 'react';
import { useTranslations } from 'use-intl';
import { PACKAGE_METHOD, VOUCHER_METHOD } from '@shared/prepaid-types';

/** The name of a payment method as stored on a payment. */
export function useMethodName() {
  const t = useTranslations('payment');
  const tp = useTranslations('payments');
  const ts = useTranslations('sell');
  return useCallback((method: string): string => {
    if (method === 'cash' || method === 'card' || method === 'wallet') return t(method);
    if (method === 'upi') return 'UPI';
    if (method === VOUCHER_METHOD) return ts('voucher');
    if (method === PACKAGE_METHOD) return ts('package');
    return method === 'other' || method === 'unknown' ? tp('other') : method;
  }, [t, tp, ts]);
}
