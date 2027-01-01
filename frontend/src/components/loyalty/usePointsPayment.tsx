'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';

/**
 * What points can pay of `due`, with the line that says so where they are chosen. Give no client while another
 * method is chosen.
 */
export function usePointsPayment(customerId: string | null | undefined, due: number) {
  const t = useTranslations('loyalty');
  const tc = useTranslations('common');
  const { money, number } = useFormat();
  const [found, setFound] = useState<{ id: string; balance: number; worth: number; failed?: boolean } | null>(null);

  // `due` is here so that a part payment shows what is left afterwards.
  useEffect(() => {
    if (!customerId) return;
    let current = true;
    api.get(`/customers/${customerId}/wallet`)
      .then(({ data }) => { if (current) setFound({ id: customerId, balance: data.balance, worth: data.worth }); })
      .catch(() => { if (current) setFound({ id: customerId, balance: 0, worth: 0, failed: true }); });
    return () => { current = false; };
  }, [customerId, due]);

  const points = customerId && found?.id === customerId ? found : null;
  const amount = points ? Math.min(due, points.worth) : 0;

  const note = customerId ? (
    <p role="status" className="rounded-lg bg-accent px-3 py-2 text-sm tabular-nums text-accent-foreground">
      {!points ? tc('loading') : points.failed ? <span className="text-destructive">{tc('loadFailed')}</span> : (
        <>
          <span className="font-medium">{t('balanceWorth', { points: number(points.balance), worth: money(points.worth) })}</span>
          {amount > 0 && amount < due && <span className="block">{t('paysPart', { amount: money(amount), rest: money(due - amount) })}</span>}
        </>
      )}
    </p>
  ) : null;

  return { amount, note };
}
