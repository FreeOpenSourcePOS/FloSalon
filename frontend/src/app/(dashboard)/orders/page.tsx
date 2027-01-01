'use client';

import axios from 'axios';
import { ClipboardList } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import type { Order } from '@/lib/types';
import { cn, requestId } from '@/lib/utils';
import { useCan } from '@/store/auth';
import { usePointsPayment } from '@/components/loyalty/usePointsPayment';
import { ItemStaff, useTicketStaff } from '@/components/pay/ItemStaff';
import { TipActions } from '@/components/pay/TipActions';
import { TipField } from '@/components/pay/TipField';
import { BillRefunds } from '@/components/refunds/BillRefunds';
import { BillActions } from '@/components/tickets/BillActions';
import { BillPayments } from '@/components/tickets/BillPayments';
import { CashFields } from '@/components/tickets/CashFields';
import { DiscountButton } from '@/components/tickets/DiscountDialog';
import { PaymentMethodSelect } from '@/components/tickets/PaymentMethodSelect';
import { REFUND_LABELS, TICKET_TONES } from '@/components/tickets/status';
import { Avatar, Person } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { LiveNote } from '@/components/ui/live-note';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { PageHeader } from '@/components/ui/page-header';

export default function OrdersPage() {
  return <Suspense><Orders /></Suspense>;
}

function Orders() {
  const t = useTranslations('orders');
  const tc = useTranslations('common');
  const tp = useTranslations('payment');
  const td = useTranslations('discounts');
  const tl = useTranslations('loyalty');
  const apiError = useApiError();
  const { money, number, dateTime } = useFormat();
  const canBill = useCan('bills.manage');
  const canCancel = useCan('orders.item.cancel');
  const [orders, setOrders] = useState<Order[] | null>(null);
  // Another page can open a ticket here with ?ticket=<id>.
  const linkedId = Number(useSearchParams().get('ticket')) || null;
  const [selectedId, setSelectedId] = useState<number | null>(linkedId);
  const [method, setMethod] = useState('cash');
  const [cash, setCash] = useState('');
  const [tip, setTip] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  // Sent again when a payment is tried again, so it is not taken twice.
  const paymentRequest = useRef('');
  const [notFound, setNotFound] = useState(false);
  const selected = orders?.find((order) => order.id === selectedId) ?? null;
  const ticketStaff = useTicketStaff(canBill ? selected?.id : undefined, selected);

  const load = useCallback(async (quiet = false) => {
    try {
      const { data } = await api.get('/orders', { params: { per_page: 100 } });
      const list: Order[] = data.orders;
      // The linked ticket can be older than the ones listed, or not exist at all.
      let missing = false;
      if (linkedId && !list.some((order) => order.id === linkedId)) {
        try {
          list.push((await api.get(`/orders/${linkedId}`)).data.order);
        } catch (err) {
          if (!axios.isAxiosError(err) || err.response?.status !== 404) throw err;
          missing = true;
        }
      }
      setNotFound(missing);
      setOrders(list);
    } catch (err) {
      setOrders((current) => current ?? []);
      if (!quiet) toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc, linkedId]);

  useEffect(() => {
    void load();
  }, [load]);

  const live = useLive(['tickets'], () => void load(true));

  function open(order: Order | null) {
    setSelectedId(order?.id ?? null);
    setCancelling(false);
    setReason('');
    setMethod('cash');
    setCash('');
    setTip('');
    paymentRequest.current = '';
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
    paymentRequest.current ||= requestId();
    const { data: paidRes } = await api.post(`/bills/${data.bill.id}/payment`, {
      method, client_request_id: paymentRequest.current,
      amount: method === 'wallet' ? Math.min(data.bill.balance, points.amount)
        : method !== 'cash' ? data.bill.balance : cash !== '' ? Number(cash) : data.bill.balance + tipped,
      ...(tipped > 0 ? { tip: tipped } : {}),
    });
    paymentRequest.current = '';
    setTip('');
    if (paidRes.points_earned > 0) toast(tl('earned', { points: number(paidRes.points_earned) }));
    if (paidRes.change > 0) toast(tp('change', { amount: money(paidRes.change) }), { duration: 15_000 });
  }, t('paymentRecorded'));

  const isOpen = selected ? ['pending', 'in-service'].includes(selected.status) : false;
  const due = selected ? selected.bill?.balance ?? selected.total : 0;
  // Points pay the bill only, never a tip.
  const tipped = method === 'wallet' ? 0 : Number(tip) || 0;
  const cashShort = method === 'cash' && cash !== '' && Number(cash) < due + tipped;
  const paid = selected?.bill?.payment_status === 'paid';
  const hasPayments = paid || (selected?.bill?.paid_amount ?? 0) > 0;
  const points = usePointsPayment(method === 'wallet' && canBill && isOpen && !paid ? selected?.customer?.id : undefined, due);

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHeader title={t('title')}>
        <LiveNote live={live} />
      </PageHeader>

      {notFound && <Notice role="status"><span className="min-w-0 flex-1">{t('notFound')}</span></Notice>}

      <DataTable
        loading={!orders}
        empty={orders?.length === 0}
        icon={ClipboardList}
        emptyText={t('empty')}
        columns={[{ label: t('ticketNumber') }, { label: t('customer') }, { label: t('stylist') }, { label: t('created') }, { label: tc('status') }, { label: t('total'), end: true }]}
      >
        {orders?.map((o) => (
          <tr key={o.id} className="cursor-pointer" onClick={() => open(o)}>
            <td className="whitespace-nowrap font-medium">
              <button type="button" className="rounded underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"><bdi>{o.order_number}</bdi></button>
            </td>
            <td>{o.customer?.name ? <Person name={o.customer.name} /> : '—'}</td>
            <td>{o.stylist?.name || '—'}</td>
            <td className="whitespace-nowrap text-muted-foreground"><bdi>{dateTime(o.created_at)}</bdi></td>
            <td>
              <span className="flex flex-wrap gap-1.5">
                <Badge tone={TICKET_TONES[o.status]}>{t(`status.${o.status}`)}</Badge>
                {o.refund && <Badge tone="warning">{t(REFUND_LABELS[o.refund])}</Badge>}
              </span>
            </td>
            <td className="whitespace-nowrap text-end font-semibold tabular-nums">{money(o.total)}</td>
          </tr>
        ))}
      </DataTable>

      <Modal open={!!selected} onClose={() => open(null)} title={selected?.order_number || ''}>
        {selected && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 text-sm">
              {selected.customer?.name && <Avatar name={selected.customer.name} className="size-10 text-sm" />}
              <div className="min-w-0 flex-1">
                {selected.customer?.name && <p className="truncate font-medium">{selected.customer.name}</p>}
                <p className="text-xs text-muted-foreground"><bdi>{dateTime(selected.created_at)}</bdi>{selected.stylist?.name && ` · ${selected.stylist.name}`}</p>
              </div>
              <Badge tone={TICKET_TONES[selected.status]}>{t(`status.${selected.status}`)}</Badge>
            </div>
            <div className="rounded-xl border border-border text-sm">
              <ul className="space-y-2 p-4">
                {selected.items?.map((item) => (
                  <li key={item.id}>
                    <div className={cn('flex justify-between gap-3', item.status === 'cancelled' && 'text-muted-foreground line-through')}>
                      <span>{item.product_name} <span className="text-muted-foreground">× {number(item.quantity)}</span></span>
                      <span className="tabular-nums">{money(item.total)}</span>
                    </div>
                    {ticketStaff.staff && item.status !== 'cancelled' && (
                      <ItemStaff key={item.id} itemId={item.id!} itemName={item.product_name} staff={ticketStaff.staff} editable={isOpen && !paid}
                        onSaved={() => load(true)} />
                    )}
                  </li>
                ))}
                {selected.discount_amount > 0 && (
                  <li className="flex justify-between gap-3">
                    <span className="min-w-0 truncate text-muted-foreground">
                      {td('discount')}{selected.discount_reason && ` · ${selected.discount_reason}`}
                    </span>
                    <span className="tabular-nums">−{money(selected.discount_amount)}</span>
                  </li>
                )}
              </ul>
              <div className="flex items-center justify-between gap-3 rounded-b-xl border-t border-border bg-secondary px-4 py-3">
                <span className="font-semibold">{t('total')}</span>
                <span className="text-lg font-bold tabular-nums">{money(selected.total)}</span>
              </div>
            </div>
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="text-muted-foreground">{tp('title')}</span>
              <Badge tone={paid && !selected.refund ? 'success' : 'warning'}>
                {selected.refund ? t(REFUND_LABELS[selected.refund]) : tp(`status.${selected.bill?.payment_status || 'unpaid'}`)}
              </Badge>
            </div>
            {canBill && selected.bill && hasPayments && <BillPayments key={`payments_${selected.id}`} bill={selected.bill} onChanged={() => load(true)} />}

            {isOpen && !paid && canBill && !cancelling && (
              <div className="space-y-3">
                <DiscountButton key={selected.id} order={selected} onSaved={() => load(true)} />
                <Field label={tp('method')}>
                  <PaymentMethodSelect value={method} onChange={setMethod} allowWallet={!!selected.customer} />
                </Field>
                {method !== 'wallet' && <TipField id="order_tip" value={tip} onChange={setTip} />}
                {method === 'cash' && <CashFields id="order_cash" due={due + tipped} value={cash} onChange={setCash} />}
                {points.note}
                <Button size="xl" className="w-full" onClick={() => takePayment(selected)}
                  disabled={busy || cashShort || tipped < 0 || (method === 'wallet' && points.amount <= 0)}>{t('takePayment')}</Button>
              </div>
            )}

            {selected.bill && <BillActions key={`actions_${selected.id}`} order={selected} bill={selected.bill} customerPhone={selected.customer?.phone} />}
            {paid && selected.bill && <TipActions key={`tip_${selected.id}`} bill={selected.bill} onChanged={() => load(true)} />}
            {paid && selected.bill && <BillRefunds key={`refunds_${selected.id}`} bill={selected.bill} onChanged={() => load(true)} />}

            {isOpen && !paid && !cancelling && (
              <div className="flex gap-2">
                {selected.status === 'pending' && (
                  <Button variant="outline" className="flex-1" disabled={busy} onClick={() => startService(selected)}>{t('startService')}</Button>
                )}
                {canCancel && !hasPayments && (
                  <Button variant="outline" className="flex-1 text-destructive" disabled={busy} onClick={() => setCancelling(true)}>{t('cancelTicket')}</Button>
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
