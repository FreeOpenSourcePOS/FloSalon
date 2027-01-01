'use client';

/** A client's packages, membership and vouchers on their card: what is left and until when. */
import type { HoldingsAnswer, PrepaidHolding } from '@shared/prepaid-types';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { isUsedUp, StatusBadge, useLeftText } from './holding';

export interface ClientHoldingsProps {
  customerId: string;
}

export function ClientHoldings({ customerId }: ClientHoldingsProps) {
  const t = useTranslations('prepaid');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const { date } = useFormat();
  const leftText = useLeftText();
  const [held, setHeld] = useState<PrepaidHolding[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<HoldingsAnswer>('/prepaid', { params: { customer_id: customerId } });
      // Not what they only bought for someone else, nor what is over.
      setHeld(data.holdings.filter((one) => (one.status === 'active' || one.status === 'pending') && !isUsedUp(one)
        && (one.customer_id === customerId || one.people.some((person) => person.customer_id === customerId))));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [customerId]);
  useEffect(() => { void load(); }, [load]);

  return (
    <Card>
      <CardHeader><CardTitle>{t('holds')}</CardTitle></CardHeader>
      {failed ? (
        <p role="alert" className="flex items-center justify-between gap-3 p-4 text-sm text-destructive">
          {tc('loadFailed')}
          <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
        </p>
      ) : !held ? <Skeleton className="m-4 h-12" />
        : !held.length ? <p className="p-4 text-sm text-muted-foreground">{t('noHoldings')}</p> : (
          <ul className="divide-y divide-border">
            {held.map((one) => (
              <li key={one.id}>
                <Link href={`/prepaid?id=${encodeURIComponent(one.id)}`} className="block px-4 py-2.5 text-sm outline-none hover:bg-secondary focus-visible:bg-secondary">
                  <span className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate font-medium">{one.name}{one.code && <bdi dir="ltr"> {one.code.slice(-4)}</bdi>}</span>
                    {(one.expired || one.status === 'pending') && <StatusBadge held={one} />}
                  </span>
                  <span className="block">{leftText(one)}</span>
                  <span className="block text-xs text-muted-foreground">{t('validTo')}: {one.ends_on ? date(one.ends_on) : t('noEnd')}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
    </Card>
  );
}
