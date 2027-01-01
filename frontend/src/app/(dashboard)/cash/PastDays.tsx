'use client';

import axios from 'axios';
import type { PastDay, PastDayView } from '@shared/cash-day';
import { CalendarCheck, Eye, Printer } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import { sendPrintJob } from '@/lib/printing';
import { useCan } from '@/store/auth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useMethodName } from '@/components/tickets/useMethodName';
import { ReportBody } from './Report';

/** Only the report is on paper, in black on white whatever the theme. */
const PRINT_STYLE = `@media print {
  @page { size: A4; margin: 15mm; }
  body > *:not(.day-report-sheet) { display: none !important; }
  .day-report-sheet { display: block !important; background: #fff; color: #000; }
}`;

export function PastDays({ onReopened }: { onReopened: () => void }) {
  const t = useTranslations('cash');
  const tr = useTranslations('receipt');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { date, money, number } = useFormat();
  const methodName = useMethodName();
  const [days, setDays] = useState<PastDay[] | null>(null);
  const [open, setOpen] = useState<PastDay | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/cash/days');
      setDays(data.days);
    } catch (err) {
      setDays((current) => current ?? []);
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc]);
  useEffect(() => { void load(); }, [load]);
  useLive(['cash'], () => void load());

  return (
    <>
      <DataTable
        loading={!days}
        empty={days?.length === 0}
        icon={CalendarCheck}
        emptyText={t('noPast')}
        columns={[{ label: t('date') }, { label: t('closedBy') }, { label: tr('dayDifference') }, { label: '' }]}
      >
        {days?.map((day) => (
          <tr key={day.id}>
            <td className="whitespace-nowrap">
              <bdi>{date(day.business_date)}</bdi>
              <span className="block text-xs text-muted-foreground">{tr('dayNumber', { number: number(day.number) })}</span>
            </td>
            <td>{day.closed_by}</td>
            <td>
              <span className="flex flex-wrap gap-1.5">
                {day.differences.length === 0 && <Badge tone="success">{t('matched')}</Badge>}
                {day.differences.map((row) => (
                  <Badge key={row.method} tone="warning">{methodName(row.method)} <bdi>{row.amount > 0 ? '+' : ''}{money(row.amount)}</bdi></Badge>
                ))}
                {day.changed && <Badge tone="warning">{tr('dayChanged')}</Badge>}
                {day.status === 'open' && <Badge tone="accent">{t('openAgain')}</Badge>}
              </span>
            </td>
            <td className="text-end">
              <IconButton icon={Eye} label={t('view')} name={date(day.business_date)} onClick={() => setOpen(day)} />
            </td>
          </tr>
        ))}
      </DataTable>
      <Modal open={!!open} onClose={() => setOpen(null)} title={tr('dayReport')} className="max-w-2xl">
        {open && <DayView key={open.id} id={open.id} onReopened={onReopened} />}
      </Modal>
    </>
  );
}

function DayView({ id, onReopened }: { id: number; onReopened: () => void }) {
  const t = useTranslations('cash');
  const tr = useTranslations('receipt');
  const tc = useTranslations('common');
  const tb = useTranslations('bill');
  const tp = useTranslations('payments');
  const apiError = useApiError();
  const { money } = useFormat();
  const methodName = useMethodName();
  const canPrint = useCan('printers.print');
  const [revision, setRevision] = useState<number>();
  const [view, setView] = useState<PastDayView | null>(null);
  const [failed, setFailed] = useState(false);
  const [reopening, setReopening] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get(`/cash/days/${id}`, { params: revision ? { revision } : {} });
      setView(data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [id, revision]);
  useEffect(() => { void load(); }, [load]);

  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
      </p>
    );
  }
  if (!view) return <Skeleton className="h-64 rounded-xl" />;

  async function printReceipt() {
    setBusy(true);
    try {
      const { warnings } = await sendPrintJob(`/cash/days/${id}/print`, { revision: view!.report.revision });
      toast.success(tc('done'));
      warnings.forEach((warning) => toast(warning));
    } catch (err) {
      toast.error(apiError(err, t('printFailed')));
    }
    setBusy(false);
  }

  async function reopen(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post(`/cash/${id}/reopen`, { version: view!.version, reason });
      toast.success(tc('done'));
      onReopened();
    } catch (err) {
      const stale = axios.isAxiosError(err) && err.response?.data?.code === 'stale';
      toast.error(stale ? t('changedMeanwhile') : apiError(err, tc('saveFailed')));
      setBusy(false);
      void load();
    }
  }

  const changes = view.changes.length > 0 && (
    <div>
      <p className="font-semibold">{tr('dayChanged')}</p>
      {view.changes.map((change) => (
        <p key={change.method}>{methodName(change.method)}: <bdi className="tabular-nums">{change.amount > 0 ? '+' : ''}{money(change.amount)}</bdi></p>
      ))}
    </div>
  );

  return (
    <div className="space-y-4">
      {view.revisions.length > 1 && (
        <Field label={t('version')} htmlFor="report_revision">
          <Select id="report_revision" value={view.report.revision} onChange={(e) => setRevision(Number(e.target.value))}>
            {view.revisions.map((one) => <option key={one} value={one}>{tr('dayRevision', { number: String(one) })}</option>)}
          </Select>
        </Field>
      )}
      {changes && <Notice>{changes}<p className="w-full">{t('changedNote')}</p></Notice>}
      {view.reopen_reason && <p className="text-sm text-muted-foreground">{t('reopenedBecause', { reason: view.reopen_reason })}</p>}
      <ReportBody report={view.report} />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => window.print()}><Printer className="size-4" /> {tb('print')}</Button>
        {canPrint && <Button variant="outline" disabled={busy} onClick={() => void printReceipt()}><Printer className="size-4" /> {t('receiptPrinter')}</Button>}
        {view.can_reopen && !reopening && <Button variant="outline" className="ms-auto" onClick={() => setReopening(true)}>{t('reopen')}</Button>}
      </div>
      {view.can_reopen && reopening && (
        <form onSubmit={reopen} className="space-y-3">
          <Field label={t('reopenReason')} htmlFor="reopen_reason">
            <Input id="reopen_reason" required autoFocus maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Button type="submit" className="w-full" disabled={busy}>{t('reopen')}</Button>
        </form>
      )}
      {createPortal(
        <div className="day-report-sheet hidden">
          <style>{PRINT_STYLE}</style>
          <h1 className="mb-2 text-lg font-bold">{tr('dayReport')}</h1>
          <ReportBody report={view.report} />
          {changes && <div className="mt-3 text-sm">{changes}</div>}
        </div>,
        document.body,
      )}
    </div>
  );
}
