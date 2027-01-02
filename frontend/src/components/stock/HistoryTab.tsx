'use client';

import { STOCK_REASONS, type StockList, type StockMove, type StockMoveList } from '@shared/stock-types';
import { Download, History } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { LoadFailed } from '@/components/reminders/LoadFailed';
import { isDate } from '@/components/reports/period';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { DateInput } from '@/components/ui/date-input';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import { useReasonNames, useStockFile } from './shared';

/** A long history is too much to draw; the file has every row. */
const SHOWN = 200;
const LINK = 'rounded underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50';

export function HistoryTab({ productId }: { productId: string }) {
  const t = useTranslations('stock');
  const tc = useTranslations('common');
  const ta = useTranslations('audit');
  const td = useTranslations('dashboard');
  const tp = useTranslations('payments');
  const tpay = useTranslations('pay');
  const tr = useTranslations('reports');
  const tv = useTranslations('calendar');
  const tre = useTranslations('receipt');
  const { number, dateTime } = useFormat();
  const reasons = useReasonNames();
  const file = useStockFile();
  const mayOpenTickets = useCan('orders.use');
  const [product, setProduct] = useState(productId);
  const [reason, setReason] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const apiError = useApiError();

  const products = useLiveGet<StockList>('/stock', ['stock']);
  const wrongOrder = isDate(from) && isDate(to) && to < from;
  const query = new URLSearchParams({
    ...(product && { product_id: product }), ...(reason && { reason }),
    ...(isDate(from) && { from }), ...(isDate(to) && { to }),
  });
  const { data, failed, reload } = useLiveGet<StockMoveList>(wrongOrder ? null : `/stock/moves?${query}`, ['stock']);
  const moves = data?.moves;

  /** What the row came from, in words. */
  const ref = (move: StockMove) => [
    move.refund_number && t('refundRef', { number: move.refund_number }),
    move.order_number && tre('ticket', { number: move.order_number }),
    move.purchase_number && t('purchaseRef', { number: move.purchase_number }),
  ].filter(Boolean).join(', ');

  /** Every row, also those too old for the list. */
  async function download() {
    let all = moves!;
    if (data!.more) {
      setBusy(true);
      try {
        all = (await api.get<StockMoveList>(`/stock/moves?${query}`, { params: { all: 1 } })).data.moves;
      } catch (error) {
        toast.error(apiError(error, tc('loadFailed')));
        return;
      } finally {
        setBusy(false);
      }
    }
    file.save('stock-history', [
      [t('when'), t('product'), tp('reason'), t('howMuch'), t('left'), tpay('who'), t('source'), tv('note')],
      ...all.map((move) => [
        dateTime(move.at), move.product_name, reasons[move.reason], move.quantity, move.balance, move.by_name, ref(move), move.note,
      ]),
    ]);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start gap-3">
        <Field label={td('periodStart')} htmlFor="moves_from">
          <DateInput id="moves_from" value={from} onChange={(e) => setFrom(e.target.value)} pickerLabel={td('openDatePicker')} />
        </Field>
        <Field label={td('periodEnd')} htmlFor="moves_to">
          <DateInput id="moves_to" value={to} aria-invalid={wrongOrder} onChange={(e) => setTo(e.target.value)} pickerLabel={td('openDatePicker')} />
          {wrongOrder && <p role="alert" className="mt-1 text-xs font-medium text-destructive">{ta('dateOrder')}</p>}
        </Field>
        <Field label={t('product')} htmlFor="moves_product" className="w-56 max-w-full">
          <Select id="moves_product" value={product} onChange={(e) => setProduct(e.target.value)}>
            <option value="">{tpay('targetProducts')}</option>
            {products.data?.products.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </Field>
        <Field label={tp('reason')} htmlFor="moves_reason" className="w-52 max-w-full">
          <Select id="moves_reason" value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">{t('allReasons')}</option>
            {STOCK_REASONS.map((value) => <option key={value} value={value}>{reasons[value]}</option>)}
          </Select>
        </Field>
        <Button variant="outline" className="ms-auto self-end" disabled={busy || !moves?.length} onClick={() => void download()}>
          <Download className="size-4" /> {ta('download')}
        </Button>
      </div>

      {(failed || (products.failed && !products.data)) && (
        <LoadFailed onRetry={() => { void reload(); void products.reload(); }} />
      )}
      {data?.more && <p className="text-sm text-muted-foreground">{t('olderLeftOut', { count: number(data.moves.length) })}</p>}

      {!wrongOrder && !(failed && !data) && (
        <DataTable
          loading={!moves}
          empty={moves?.length === 0}
          icon={History}
          emptyText={[...query].length ? tc('noResults') : t('historyEmpty')}
          columns={[
            { label: t('when') }, { label: t('product') }, { label: tp('reason') }, { label: t('howMuch'), end: true },
            { label: t('left'), end: true }, { label: tpay('who') },
          ]}
        >
          {moves?.slice(0, SHOWN).map((move) => (
            <tr key={move.id} className="align-top">
              <td className="whitespace-nowrap"><bdi>{dateTime(move.at)}</bdi></td>
              <td className="min-w-32 font-medium">{move.product_name}</td>
              <td className="min-w-48">
                {reasons[move.reason]}
                <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  {move.refund_number && <bdi>{t('refundRef', { number: move.refund_number })}</bdi>}
                  {move.order_number && (mayOpenTickets && move.order_id
                    ? <Link className={LINK} href={`/orders?ticket=${move.order_id}`}>{tre('ticket', { number: move.order_number })}</Link>
                    : <bdi>{tre('ticket', { number: move.order_number })}</bdi>)}
                  {move.purchase_id && move.purchase_number && (
                    <Link className={LINK} href={`/stock?tab=purchases&purchase=${move.purchase_id}`}>
                      {t('purchaseRef', { number: move.purchase_number })}
                    </Link>
                  )}
                  {move.count_id && <Link className={LINK} href={`/stock?tab=counts&count=${move.count_id}`}>{t('showCount')}</Link>}
                </span>
                {move.note && <bdi className="block text-xs text-muted-foreground">{move.note}</bdi>}
              </td>
              <td className="whitespace-nowrap text-end font-semibold tabular-nums">
                <bdi dir="ltr">{move.quantity > 0 ? '+' : ''}{number(move.quantity)}</bdi>
              </td>
              <td className="text-end tabular-nums">{number(move.balance)}</td>
              <td>{move.by_name ?? '—'}</td>
            </tr>
          ))}
        </DataTable>
      )}
      {!!moves && moves.length > SHOWN && (
        <p className="text-sm text-muted-foreground">{tr('shownRows', { shown: number(SHOWN), total: number(moves.length) })}</p>
      )}
    </div>
  );
}
