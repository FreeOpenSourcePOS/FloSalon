'use client';

import type { PurchaseResponse } from '@shared/stock-types';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { LoadFailed } from '@/components/reminders/LoadFailed';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import { namesOf, refusalOf, useAlive } from './shared';

export function PurchaseDetail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const t = useTranslations('stock');
  const tc = useTranslations('common');
  const tv = useTranslations('calendar');
  const tb = useTranslations('board');
  const to = useTranslations('orders');
  const apiError = useApiError();
  const { money, number, date, dateTime } = useFormat();
  const mayChange = useCan('stock.manage');
  const alive = useAlive();
  const { data, failed, reload } = useLiveGet<PurchaseResponse>(`/stock/purchases/${encodeURIComponent(id)}`, ['stock']);
  const purchase = data?.purchase;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');

  async function undo() {
    setBusy(true);
    setRefused('');
    try {
      await api.post(`/stock/purchases/${encodeURIComponent(id)}/undo`);
      toast.success(t('purchaseUndone'));
      onChanged();
    } catch (error) {
      const refusal = refusalOf(error);
      if (alive.current && refusal?.code === 'not_enough') setRefused(t('notEnough', { names: namesOf(refusal) }));
      else toast.error(apiError(error, tc('saveFailed')));
    }
    await reload();
    if (!alive.current) return;
    setAsking(false);
    setBusy(false);
  }

  return (
    <Modal open onClose={onClose} title={purchase ? t('purchaseRef', { number: purchase.number }) : t('purchase')} className="max-w-2xl">
      {failed && <LoadFailed onRetry={() => void reload()} />}
      {!purchase && !failed && <Skeleton className="h-40" />}
      {purchase && (
        <div className="space-y-4 text-sm">
          <p className="text-muted-foreground">
            <bdi>{date(purchase.date)}</bdi> · {purchase.supplier_name ?? t('noSupplier')}
            {purchase.invoice_number && <> · {t('invoice')}: <bdi>{purchase.invoice_number}</bdi></>}
            {purchase.by_name && <> · {purchase.by_name}</>}
          </p>
          {purchase.note && <p><bdi>{purchase.note}</bdi></p>}
          <div className="overflow-x-auto">
            <table className="w-full [&_td]:py-2 [&_td]:pe-3 [&_th]:py-2 [&_th]:pe-3">
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th className="text-start font-medium">{t('product')}</th>
                  <th className="text-end font-medium">{tb('quantity')}</th>
                  <th className="text-end font-medium">{t('costOne')}</th>
                  <th className="text-end font-medium">{t('lineTotal')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {purchase.lines.map((line) => (
                  <tr key={line.id}>
                    <td>{line.product_name}</td>
                    <td className="text-end tabular-nums">{number(line.quantity)}</td>
                    <td className="whitespace-nowrap text-end tabular-nums">{money(line.unit_cost)}</td>
                    <td className="whitespace-nowrap text-end tabular-nums">{money(line.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-border font-semibold">
                <tr>
                  <th scope="row" colSpan={3} className="text-start">{to('total')}</th>
                  <td className="whitespace-nowrap text-end tabular-nums">{money(purchase.total)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          {purchase.status === 'undone' && (
            <p className="font-medium">{t('undoneBy', { name: purchase.undone_by_name ?? '—', time: dateTime(purchase.undone_at) })}</p>
          )}
          {refused && <p role="alert" className="font-medium text-destructive">{refused}</p>}
          {mayChange && purchase.status === 'received' && (asking ? (
            <div className="space-y-3">
              <Notice><span className="min-w-0 flex-1">{t('undoConfirm')}</span></Notice>
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="outline" disabled={busy} autoFocus onClick={() => setAsking(false)}>{tv('goBack')}</Button>
                <Button variant="destructive" disabled={busy} onClick={() => void undo()}>{t('undoPurchase')}</Button>
              </div>
            </div>
          ) : (
            <Button variant="outline" onClick={() => setAsking(true)}>{t('undoPurchase')}</Button>
          ))}
        </div>
      )}
    </Modal>
  );
}
