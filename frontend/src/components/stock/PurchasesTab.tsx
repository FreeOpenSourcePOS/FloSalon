'use client';

import type { PurchaseList, PurchaseSummary, SupplierList } from '@shared/stock-types';
import { Download, Plus, Truck } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { LoadFailed } from '@/components/reminders/LoadFailed';
import { isDate } from '@/components/reports/period';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { DateInput } from '@/components/ui/date-input';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import { useCan } from '@/store/auth';
import { PurchaseDetail } from './PurchaseDetail';
import { PurchaseForm } from './PurchaseForm';
import { useStockFile } from './shared';

/** `linked` opens that purchase, from the history. */
export function PurchasesTab({ linked, onLinkDone }: { linked: string | null; onLinkDone: () => void }) {
  const t = useTranslations('stock');
  const tc = useTranslations('common');
  const ta = useTranslations('audit');
  const td = useTranslations('dashboard');
  const tv = useTranslations('calendar');
  const tre = useTranslations('receipt');
  const tpay = useTranslations('pay');
  const tor = useTranslations('orders');
  const { money, number, date } = useFormat();
  const file = useStockFile();
  const mayChange = useCan('stock.manage');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [supplier, setSupplier] = useState('');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(linked);

  const suppliers = useLiveGet<SupplierList>('/stock/suppliers', ['stock']);
  const wrongOrder = isDate(from) && isDate(to) && to < from;
  const query = new URLSearchParams({
    ...(supplier && { supplier_id: supplier }), ...(isDate(from) && { from }), ...(isDate(to) && { to }),
  });
  const { data, failed, reload } = useLiveGet<PurchaseList>(wrongOrder ? null : `/stock/purchases?${query}`, ['stock']);
  const rows = data?.purchases;
  const status = (row: PurchaseSummary) => (row.status === 'undone' ? t('undone') : t('received'));

  const download = () => file.save('purchases', [
    [tre('number'), tv('date'), t('supplier'), t('invoice'), tpay('productsSold'), file.heading(tor('total')), tc('status'), tpay('who')],
    ...rows!.map((row) => [
      row.number, row.date, row.supplier_name, row.invoice_number, row.line_count, file.amount(row.total), status(row), row.by_name,
    ]),
  ]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start gap-3">
        <Field label={td('periodStart')} htmlFor="purchases_from">
          <DateInput id="purchases_from" value={from} onChange={(e) => setFrom(e.target.value)} pickerLabel={td('openDatePicker')} />
        </Field>
        <Field label={td('periodEnd')} htmlFor="purchases_to">
          <DateInput id="purchases_to" value={to} aria-invalid={wrongOrder} onChange={(e) => setTo(e.target.value)} pickerLabel={td('openDatePicker')} />
          {wrongOrder && <p role="alert" className="mt-1 text-xs font-medium text-destructive">{ta('dateOrder')}</p>}
        </Field>
        <Field label={t('supplier')} htmlFor="purchases_supplier" className="w-56 max-w-full">
          <Select id="purchases_supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)}>
            <option value="">{t('allSuppliers')}</option>
            {suppliers.data?.suppliers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </Field>
        <div className="ms-auto flex flex-wrap gap-3 self-end">
          <Button variant="outline" disabled={!rows?.length} onClick={download}><Download className="size-4" /> {ta('download')}</Button>
          {mayChange && <Button onClick={() => setAdding(true)}><Plus className="size-4" /> {t('newPurchase')}</Button>}
        </div>
      </div>

      {(failed || (suppliers.failed && !suppliers.data)) && (
        <LoadFailed onRetry={() => { void reload(); void suppliers.reload(); }} />
      )}

      {!wrongOrder && !(failed && !data) && (
        <DataTable
          loading={!rows}
          empty={rows?.length === 0}
          icon={Truck}
          emptyText={[...query].length ? tc('noResults') : t('purchasesEmpty')}
          columns={[
            { label: tre('number') }, { label: tv('date') }, { label: t('supplier') }, { label: t('invoice') },
            { label: tpay('productsSold'), end: true }, { label: tor('total'), end: true }, { label: tc('status') },
          ]}
        >
          {rows?.map((row) => (
            <tr key={row.id} className="cursor-pointer" onClick={() => setOpen(row.id)}>
              <td className="whitespace-nowrap">
                <button type="button" className="rounded font-medium outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
                  <bdi>{row.number}</bdi>
                </button>
              </td>
              <td className="whitespace-nowrap"><bdi>{date(row.date)}</bdi></td>
              <td>{row.supplier_name ?? '—'}</td>
              <td>{row.invoice_number ? <bdi>{row.invoice_number}</bdi> : '—'}</td>
              <td className="text-end tabular-nums">{number(row.line_count)}</td>
              <td className="whitespace-nowrap text-end font-semibold tabular-nums">{money(row.total)}</td>
              <td><Badge tone={row.status === 'undone' ? 'neutral' : 'success'}>{status(row)}</Badge></td>
            </tr>
          ))}
        </DataTable>
      )}

      {adding && (
        <PurchaseForm
          suppliers={suppliers.data?.suppliers ?? []}
          onSupplierAdded={suppliers.reload}
          onClose={() => setAdding(false)}
          onSaved={() => { setAdding(false); void reload(); }}
        />
      )}
      {open && (
        <PurchaseDetail id={open} onClose={() => { setOpen(null); if (linked) onLinkDone(); }} onChanged={() => void reload()} />
      )}
    </div>
  );
}
