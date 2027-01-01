'use client';

import { Printer, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { sendPrintJob } from '@/lib/printing';
import type { Bill, Refund } from '@/lib/types';
import { useCan } from '@/store/auth';
import { RefundDialog } from '@/components/refunds/RefundDialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** The credit notes of a paid bill, and the button to make one. */
export function BillRefunds({ bill, onChanged }: { bill: Bill; onChanged: () => Promise<unknown> }) {
  const t = useTranslations('refunds');
  const tb = useTranslations('bill');
  const tp = useTranslations('payments');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { money, dateTime } = useFormat();
  const canView = useCan('refunds.view');
  const canStart = useCan('bills.manage');
  const canPrint = useCan('printers.print');
  const [refunds, setRefunds] = useState<Refund[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [printing, setPrinting] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!canView) return;
    try {
      const { data } = await api.get('/refunds', { params: { bill_id: bill.id } });
      setRefunds(data.refunds);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [bill.id, canView]);

  // A new `bill` object means the ticket was fetched again, so there may be a new credit note.
  useEffect(() => {
    void load();
  }, [load, bill]);

  async function print(refund: Refund) {
    setPrinting(refund.id);
    try {
      const { warnings } = await sendPrintJob(`/refunds/${refund.id}/print`);
      toast.success(tb('printed'));
      for (const warning of warnings) toast(warning, { duration: 8000 });
    } catch (err) {
      toast.error(apiError(err, tb('printFailed')));
    } finally {
      setPrinting(null);
    }
  }

  if (!canView) return null;
  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
      </p>
    );
  }
  if (!refunds) return <Skeleton className="h-9 rounded-xl" />;

  const refunded = refunds.reduce((sum, refund) => sum + refund.total, 0);
  // Half of the smallest unit of any currency, against what adding decimals leaves over.
  const left = bill.total - refunded > 0.0004;

  return (
    <div className="space-y-2">
      {refunds.length > 0 && (
        <ul aria-label={t('list')} className="divide-y divide-border rounded-xl border border-border text-sm">
          {refunds.map((refund) => (
            <li key={refund.id} className="flex items-center gap-3 px-4 py-2">
              <span className="min-w-0 flex-1">
                <span className="font-medium"><bdi>{refund.number}</bdi></span>
                <span className="block text-xs text-muted-foreground"><bdi>{dateTime(refund.at)}</bdi></span>
              </span>
              <span className="tabular-nums">{money(-refund.total)}</span>
              {canPrint && (
                <Button variant="ghost" size="sm" disabled={printing === refund.id} aria-label={`${tb('print')}: ${refund.number}`} onClick={() => void print(refund)}>
                  <Printer className="h-4 w-4" /> {tb('print')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canStart && left && (
        <Button variant="outline" className="w-full" onClick={() => setOpen(true)}>
          <Undo2 className="h-4 w-4" /> {t('refund')}
        </Button>
      )}
      {open && <RefundDialog bill={bill} onClose={() => setOpen(false)} onSaved={async () => { setOpen(false); await Promise.all([load(), onChanged()]); }} />}
    </div>
  );
}
