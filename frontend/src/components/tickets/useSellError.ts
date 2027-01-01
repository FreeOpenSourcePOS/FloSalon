import axios from 'axios';
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';
import { PREPAID_ERRORS, type PrepaidErrorCode } from '@shared/prepaid-types';
import { useApiError } from '@/hooks/useApiError';

/** Messages of the app that come without a code. */
const KNOWN = {
  'This needs prices that include tax': 'needsIncluded',
  'Take the bill discount off to use this voucher': 'voucherDiscount',
  'A ticket that sells a gift voucher takes no bill discount': 'voucherDiscount',
} as const;

const codeOf = (error: unknown): PrepaidErrorCode | undefined => {
  const code = axios.isAxiosError(error) ? error.response?.data?.code : undefined;
  return (PREPAID_ERRORS as readonly string[]).includes(code) ? code : undefined;
};

/** True when a package, membership or voucher could not be used or changed as asked. */
export const isRefusal = (error: unknown) => !!codeOf(error);

/** As `useApiError`, with plain words for the refusals of packages, memberships and vouchers. */
export function useSellError() {
  const apiError = useApiError();
  const t = useTranslations('sell.errors');
  return useCallback((error: unknown, fallback: string): string => {
    if (axios.isAxiosError(error) && error.response && error.response.status !== 429) {
      const code = codeOf(error);
      if (code) return t(code);
      const known = KNOWN[error.response.data?.error as keyof typeof KNOWN];
      if (known) return t(known);
    }
    return apiError(error, fallback);
  }, [apiError, t]);
}
