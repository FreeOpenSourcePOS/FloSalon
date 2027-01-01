'use client';

import type { UnpaidTips } from '@shared/pay';
import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { requestId } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** Unpaid tips, paid in cash from the drawer at day close. */
export function PayTips({ onPaid }: { onPaid: () => void }) {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const apiError = useApiError();
  const { money } = useFormat();
  const [rows, setRows] = useState<UnpaidTips['rows'] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // One id per person, sent again when a payout is tried again.
  const requests = useRef<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<UnpaidTips>('/pay/tips');
      setRows(data.rows);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function pay(staffId: string) {
    setBusy(true);
    try {
      await api.post('/pay/payouts', {
        staff_id: staffId, tips_only: true, method: 'cash', from_drawer: true,
        client_request_id: (requests.current[staffId] ||= requestId()),
      });
      delete requests.current[staffId];
      toast.success(t('markedPaid'));
      onPaid();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    await load();
    setBusy(false);
  }

  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
      </p>
    );
  }
  if (!rows) return <Skeleton className="h-24 rounded-xl" />;
  if (!rows.length) return <p className="text-sm text-muted-foreground">{t('noTips')}</p>;

  return (
    <ul className="divide-y divide-border text-sm">
      {rows.map((row) => (
        <li key={row.staff_id} className="flex items-center gap-3 py-2">
          <span className="min-w-0 flex-1 truncate font-medium">{row.name}</span>
          <span className="font-semibold tabular-nums"><bdi>{money(row.amount)}</bdi></span>
          <Button size="sm" disabled={busy} aria-label={`${t('pay')}: ${row.name} ${money(row.amount)}`} onClick={() => void pay(row.staff_id)}>{t('pay')}</Button>
        </li>
      ))}
    </ul>
  );
}
