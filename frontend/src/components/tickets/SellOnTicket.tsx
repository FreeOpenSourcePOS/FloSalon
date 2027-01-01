'use client';

import { Layers } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Order } from '@/lib/types';
import { planSale, PlanShelf, useShelf, VoucherForm, type Sale } from '@/components/pos/selling';
import { useSellError } from '@/components/tickets/useSellError';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';

/** On an unpaid ticket: adds a package, membership or voucher to it. */
export function SellOnTicket({ order, onSaved }: { order: Order; onSaved: () => unknown }) {
  const t = useTranslations('sell');
  const tc = useTranslations('common');
  const sellError = useSellError();
  const { money } = useFormat();
  const [open, setOpen] = useState(false);
  /** A plan to confirm, or the voucher form. */
  const [chosen, setChosen] = useState<Sale | 'voucher' | null>(null);
  const [busy, setBusy] = useState(false);
  const { shelf, failed, reload } = useShelf(open);

  function close() {
    setOpen(false);
    setChosen(null);
  }

  async function add(sale: Pick<Sale, 'productId' | 'request'>) {
    setBusy(true);
    try {
      await api.post(`/orders/${order.id}/items`, { items: [{ product_id: sale.productId, quantity: 1, sale: sale.request }] });
      toast.success(tc('saved'));
      close();
      await onSaved();
    } catch (err) {
      toast.error(sellError(err, tc('saveFailed')));
      void reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant="outline" className="w-full" onClick={() => setOpen(true)}>
        <Layers aria-hidden="true" className="size-4" /> {t('shelf')}
      </Button>
      <Modal open={open} onClose={close} title={t('shelf')}>
        {chosen === null ? (
          <PlanShelf shelf={shelf} failed={failed} search="" onRetry={() => void reload()}
            onPlan={(plan) => setChosen(planSale(plan, plan.id))} onVoucher={() => setChosen('voucher')} />
        ) : chosen === 'voucher' ? (
          <div className="space-y-3">
            <VoucherForm onAdd={(sale) => { if (!busy) void add({ ...sale, productId: shelf!.voucherProductId }); }} />
            <Button variant="outline" className="w-full" onClick={() => setChosen(null)}>{tc('back')}</Button>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="flex justify-between gap-3 text-sm font-medium">
              <span>{chosen.name}</span><span className="tabular-nums">{money(chosen.price)}</span>
            </p>
            {!order.customer && <p role="alert" className="text-sm font-medium text-destructive">{t('errors.needs_client')}</p>}
            <div className="flex gap-2">
              <Button variant="outline" className="flex-1" onClick={() => setChosen(null)}>{tc('back')}</Button>
              <Button className="flex-1" autoFocus disabled={busy || !order.customer} onClick={() => void add(chosen)}>{t('addToTicket')}</Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
