'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Order } from '@/lib/types';
import { useCan } from '@/store/auth';
import { BillActions } from '@/components/tickets/BillActions';
import { CashFields } from '@/components/tickets/CashFields';
import { PaymentMethodSelect } from '@/components/tickets/PaymentMethodSelect';
import { Badge, type Tone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';

const STATUS_TONES: Record<Order['status'], Tone> = {
  pending: 'warning',
  'in-service': 'accent',
  completed: 'success',
  cancelled: 'danger',
};

export default function OrdersPage() {
  return <Suspense><Orders /></Suspense>;
}

function Orders() {
  const t = useTranslations('orders');
  const tc = useTranslations('common');
  const tp = useTranslations('payment');
  const apiError = useApiError();
  const { money, number, dateTime } = useFormat();
  const canBill = useCan('bills.manage');
  const canCancel = useCan('orders.item.cancel');
  const [orders, setOrders] = useState<Order[]>([]);
  // Another page can open a ticket here with ?ticket=<id>.
  const linkedId = Number(useSearchParams().get('ticket')) || null;
  const [selectedId, setSelectedId] = useState<number | null>(linkedId);
  const [method, setMethod] = useState('cash');
  const [cash, setCash] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const selected = orders.find((order) => order.id === selectedId) ?? null;

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/orders', { params: { per_page: 100 } });
      const list: Order[] = data.orders;
      // The linked ticket can be older than the ones listed.
      if (linkedId && !list.some((order) => order.id === linkedId)) {
        list.push((await api.get(`/orders/${linkedId}`)).data.order);
      }
      setOrders(list);
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc, linkedId]);

  useEffect(() => {
    void load();
  }, [load]);

  function open(order: Order | null) {
    setSelectedId(order?.id ?? null);
    setCancelling(false);
    setReason('');
    setMethod('cash');
    setCash('');
  }

  async function run(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await work();
      toast.success(success);
      await load();
      return true;
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const startService = (order: Order) =>
    run(() => api.patch(`/orders/${order.id}/status`, { status: 'in-service' }), t('serviceStarted'));

  async function cancelTicket(order: Order) {
    const done = await run(
      () => api.patch(`/orders/${order.id}/status`, { status: 'cancelled', reason: reason.trim() || undefined }),
      t('ticketCancelled'),
    );
    if (done) open(null);
  }

  const takePayment = (order: Order) => run(async () => {
    const { data } = await api.post('/bills/generate', { order_id: order.id });
    // The API records at most the balance and says how much change to give back.
    const { data: paidRes } = await api.post(`/bills/${data.bill.id}/payment`, {
      method, amount: method === 'cash' && cash !== '' ? Number(cash) : data.bill.balance,
    });
    if (paidRes.change > 0) toast(tp('change', { amount: money(paidRes.change) }), { duration: 15_000 });
  }, t('paymentRecorded'));

  const isOpen = selected ? ['pending', 'in-service'].includes(selected.status) : false;
  const due = selected ? selected.bill?.balance ?? selected.total : 0;
  const cashShort = method === 'cash' && cash !== '' && Number(cash) < due;
  const paid = selected?.bill?.payment_status === 'paid';
  const hasPayments = paid || (selected?.bill?.paid_amount ?? 0) > 0;

  return (
    <div>
      <h1 className="text-xl font-semibold mb-4">{t('title')}</h1>

      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table className="w-full text-sm">
          <thead className="bg-[var(--secondary)]">
            <tr>
              <th className="p-3 text-start">{t('ticketNumber')}</th>
              <th className="p-3 text-start">{t('customer')}</th>
              <th className="p-3 text-start">{t('stylist')}</th>
              <th className="p-3 text-start">{t('total')}</th>
              <th className="p-3 text-start">{tc('status')}</th>
              <th className="p-3 text-start">{t('created')}</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id} className="border-t border-[var(--border)] hover:bg-[var(--secondary)] cursor-pointer" onClick={() => open(o)}>
                <td className="p-3 font-medium">
                  <button type="button" className="underline-offset-2 hover:underline"><bdi>{o.order_number}</bdi></button>
                </td>
                <td className="p-3">{o.customer?.name || '—'}</td>
                <td className="p-3">{o.stylist?.name || '—'}</td>
                <td className="p-3">{money(o.total)}</td>
                <td className="p-3"><Badge tone={STATUS_TONES[o.status]}>{t(`status.${o.status}`)}</Badge></td>
                <td className="p-3 text-[var(--muted-foreground)]">{dateTime(o.created_at)}</td>
              </tr>
            ))}
            {orders.length === 0 && (
              <tr>
                <td colSpan={6} className="p-6 text-center text-[var(--muted-foreground)]">{t('empty')}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Modal open={!!selected} onClose={() => open(null)} title={selected?.order_number || ''}>
        {selected && (
          <div className="space-y-4">
            <div className="space-y-1 text-sm">
              {selected.items?.map((item) => (
                <div key={item.id} className="flex justify-between gap-3">
                  <span className={item.status === 'cancelled' ? 'line-through' : undefined}>{item.product_name} × {number(item.quantity)}</span>
                  <span>{money(item.total)}</span>
                </div>
              ))}
            </div>
            <div className="border-t border-[var(--border)] pt-2 flex justify-between font-semibold">
              <span>{t('total')}</span>
              <span>{money(selected.total)}</span>
            </div>
            <div className="text-sm text-[var(--muted-foreground)]">
              {tp('title')}: {tp(`status.${selected.bill?.payment_status || 'unpaid'}`)}
            </div>

            {isOpen && !paid && canBill && !cancelling && (
              <div className="space-y-3">
                <Field label={tp('method')} htmlFor="order_payment_method" >
                  <PaymentMethodSelect id="order_payment_method" value={method} onChange={setMethod} allowWallet={!!selected.customer} />
                </Field>
                {method === 'cash' && <CashFields id="order_cash" due={due} value={cash} onChange={setCash} />}
                <Button className="w-full" onClick={() => takePayment(selected)} disabled={busy || cashShort}>{t('takePayment')}</Button>
              </div>
            )}

            {selected.bill && <BillActions key={selected.id} order={selected} bill={selected.bill} customerPhone={selected.customer?.phone} />}

            {isOpen && !paid && !cancelling && (
              <div className="flex gap-2">
                {selected.status === 'pending' && (
                  <Button variant="outline" className="flex-1" disabled={busy} onClick={() => startService(selected)}>{t('startService')}</Button>
                )}
                {canCancel && !hasPayments && (
                  <Button variant="destructive" className="flex-1" disabled={busy} onClick={() => setCancelling(true)}>{t('cancelTicket')}</Button>
                )}
              </div>
            )}

            {cancelling && (
              <div className="space-y-3">
                <Field label={t('cancelReason')} htmlFor="cancel_reason">
                  <Input id="cancel_reason" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
                </Field>
                <div className="flex gap-2">
                  <Button variant="outline" className="flex-1" onClick={() => setCancelling(false)}>{tc('back')}</Button>
                  <Button variant="destructive" className="flex-1" disabled={busy} onClick={() => cancelTicket(selected)}>{t('cancelTicket')}</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
