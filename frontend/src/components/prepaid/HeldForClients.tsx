'use client';

/** What clients have paid for and not used yet, in all and by client. */
import type { PrepaidReport } from '@shared/prepaid-types';
import { Ticket } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { useCan } from '@/store/auth';

/** `updates` rises when the figures should be read again. */
export function HeldForClients({ updates }: { updates: number }) {
  const t = useTranslations('prepaid');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const { money } = useFormat();
  const canOpen = useCan('customers.use');
  const [held, setHeld] = useState<PrepaidReport['held'] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setHeld((await api.get<PrepaidReport>('/reports/prepaid')).data.held);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load, updates]);

  return (
    <Section
      icon={Ticket} color="blue" title={t('heldTitle')} className="lg:col-span-2"
      action={held && <span className="text-lg font-bold tabular-nums">{money(held.valid + held.expired)}</span>}
    >
      <p className="px-5 pt-3 text-xs text-muted-foreground">{t('heldHint')}</p>
      {failed ? (
        <p role="alert" className="flex items-center justify-between gap-3 p-5 text-sm text-destructive">
          {tc('loadFailed')}
          <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
        </p>
      ) : !held ? <Skeleton className="m-5 h-24" />
        : !held.clients.length ? <p className="p-5 text-sm text-muted-foreground">{t('empty')}</p> : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-sm [&_td]:px-5 [&_td]:py-2 [&_th]:px-5 [&_th]:py-2">
              <thead className="sticky top-0 bg-card text-xs text-muted-foreground">
                <tr>
                  <th className="text-start font-medium">{t('client')}</th>
                  <th className="text-end font-medium">{t('heldValid')}</th>
                  <th className="text-end font-medium">{t('heldExpired')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                {held.clients.map((client) => (
                  <tr key={client.customer_id ?? ''}>
                    <td>
                      {client.customer_id && canOpen
                        ? <Link href={`/customers/card?id=${encodeURIComponent(client.customer_id)}`} className="rounded outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">{client.name}</Link>
                        : client.name ?? t('noClient')}
                    </td>
                    <td className="text-end">{money(client.valid)}</td>
                    <td className="text-end">{money(client.expired)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </Section>
  );
}
