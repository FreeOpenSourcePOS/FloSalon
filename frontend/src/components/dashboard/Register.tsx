'use client';

import { FileText, RefreshCw } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';

interface Amounts {
  taxable: number;
  tax: number;
  total: number;
  round_off: number;
  tax_breakdown: { title: string; rate: number; amount: number }[];
}
interface Row extends Amounts {
  kind: 'bill' | 'credit_note' | 'refund_receipt';
  number: string;
  original_number: string | null;
  date: string;
  client_name: string | null;
  gstin: string | null;
  tax_reduced: boolean;
}
interface Data { key: string; rows: Row[]; totals: Amounts & { tax_not_reduced: number } }

/** Bills and credit notes of the period with their tax. Fetched only when opened, as a year of them is long. */
export function Register({ from, to, updates }: { from?: string; to?: string; updates: number }) {
  const t = useTranslations('dashboard');
  const tc = useTranslations('common');
  const tr = useTranslations('receipt');
  const tb = useTranslations('bill');
  const tickets = useTranslations('orders');
  const ts = useTranslations('support');
  const { money, date } = useFormat();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const id = useId();
  const key = `${from}|${to}`;

  useEffect(() => {
    if (!open || !from) return;
    let current = true;
    setFailed(false);
    api.get('/reports/register', { params: { from, to } })
      .then((res) => { if (current) setData({ ...res.data, key: `${from}|${to}` }); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [open, from, to, updates, attempt]);

  const shown = data?.key === key ? data : null;
  const kindName = { credit_note: tr('creditNote'), refund_receipt: tr('refundReceipt') };

  return (
    <Section icon={FileText} color="blue" title={t('register')} className="lg:col-span-2" action={(
      <Button variant="outline" size="sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {open ? t('hideList') : t('showList')}
      </Button>
    )}>
      <div id={id} hidden={!open}>
        {failed ? (
          <div role="alert" className="flex flex-col items-center gap-3 p-6 text-sm text-muted-foreground">
            <p>{tc('loadFailed')}</p>
            <Button variant="outline" size="sm" onClick={() => setAttempt(attempt + 1)}><RefreshCw className="size-4" /> {ts('retry')}</Button>
          </div>
        ) : !shown ? (
          <div className="space-y-3 p-5">{[0, 1, 2].map((row) => <Skeleton key={row} className="h-9" />)}</div>
        ) : !shown.rows.length ? (
          <EmptyState icon={FileText} text={t('noBills')} className="min-h-44" />
        ) : (
          <>
            {/* Focusable, so that the keyboard can scroll it. */}
            <div tabIndex={0} role="region" aria-label={t('register')} className="max-h-96 overflow-auto outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50">
              <table className="w-full text-sm [&_td]:px-3 [&_td]:py-2 [&_th]:px-3 [&_th]:py-2.5 [&_tr>*:first-child]:ps-5 [&_tr>*:last-child]:pe-5">
                <thead className="sticky top-0 bg-card text-xs text-muted-foreground shadow-[0_1px_0_var(--color-border)]">
                  <tr>
                    {[tr('date'), tr('number'), tickets('customer')].map((label) => <th key={label} scope="col" className="whitespace-nowrap text-start font-medium">{label}</th>)}
                    {[tr('taxableAll'), tr('tax'), tb('total')].map((label) => <th key={label} scope="col" className="whitespace-nowrap text-end font-medium">{label}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {shown.rows.map((row) => (
                    <tr key={`${row.kind}-${row.number}`} className="align-top">
                      <td className="whitespace-nowrap"><bdi>{date(row.date)}</bdi></td>
                      <td>
                        <span className="flex flex-wrap items-center gap-2">
                          <bdi className="whitespace-nowrap font-medium">{row.number}</bdi>
                          {row.kind !== 'bill' && <Badge>{kindName[row.kind]}</Badge>}
                        </span>
                        {row.original_number && <span className="block text-xs text-muted-foreground">{tr('originalBill')} <bdi>{row.original_number}</bdi></span>}
                      </td>
                      <td>
                        {row.client_name ?? '—'}
                        {row.gstin && <bdi className="block text-xs text-muted-foreground">{row.gstin}</bdi>}
                      </td>
                      <td className="text-end tabular-nums">{money(row.taxable)}</td>
                      <td className="text-end tabular-nums">
                        {money(row.tax)}
                        {!row.tax_reduced && row.tax !== 0 && <span className="block text-xs text-muted-foreground">{t('taxKept')}</span>}
                      </td>
                      <td className="text-end font-medium tabular-nums">{money(row.total)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="sticky bottom-0 bg-card font-semibold shadow-[0_-1px_0_var(--color-border)]">
                  <tr>
                    <th scope="row" colSpan={3} className="text-start">{tb('total')}</th>
                    <td className="text-end tabular-nums">{money(shown.totals.taxable)}</td>
                    <td className="text-end tabular-nums">{money(shown.totals.tax)}</td>
                    <td className="text-end tabular-nums">{money(shown.totals.total)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <dl className="flex flex-wrap gap-x-6 gap-y-1 border-t border-border px-5 py-3 text-sm empty:hidden">
              {shown.totals.tax_breakdown.map((part) => (
                <Sum key={`${part.title}-${part.rate}`} label={part.rate ? `${part.title} ${part.rate}%` : part.title} value={money(part.amount)} />
              ))}
              {shown.totals.tax_not_reduced !== 0 && <Sum label={t('taxKept')} value={money(shown.totals.tax_not_reduced)} />}
              {shown.totals.round_off !== 0 && <Sum label={tb('roundOff')} value={money(shown.totals.round_off)} />}
            </dl>
          </>
        )}
      </div>
    </Section>
  );
}

function Sum({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}
