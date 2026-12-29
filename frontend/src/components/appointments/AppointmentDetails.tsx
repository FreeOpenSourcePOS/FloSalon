'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { MessageCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { FREES_THE_SLOT, NEXT_STATUS, STYLIST_STATUSES, type AppointmentStatus } from '@shared/appointments';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import type { Appointment } from '@/lib/types';
import { shareBillViaWhatsApp } from '@/lib/whatsapp-share';
import { useAuthStore, useCan } from '@/store/auth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { STATUS_TONES } from './status';

/** What was booked, and everything that can be done with it now. */
export function AppointmentDetails({ appointment, onChanged, onEdit }: {
  appointment: Appointment;
  onChanged: () => Promise<void>;
  onEdit: () => void;
}) {
  const t = useTranslations('appointments');
  const tb = useTranslations('bill');
  const tc = useTranslations('common');
  const tp = useTranslations('pos');
  const apiError = useApiError();
  const router = useRouter();
  const { money, fullDate, time, number, roundMoney } = useFormat();
  const tenant = useAuthStore((state) => state.tenant);
  const canManage = useCan('appointments.manage');
  const [busy, setBusy] = useState(false);

  const freed = FREES_THE_SLOT.includes(appointment.status);
  const checkedOut = appointment.order_id !== null;
  const next = checkedOut ? [] : NEXT_STATUS[appointment.status].filter((status) => canManage || STYLIST_STATUSES.includes(status));
  const phone = toE164(appointment.customer_phone || '', tenant?.country || '');
  const localDate = appointment.local_start.slice(0, 10);

  async function setStatus(status: AppointmentStatus) {
    setBusy(true);
    try {
      await api.patch(`/appointments/${appointment.id}/status`, { status });
      toast.success(tc('saved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    await onChanged();
    setBusy(false);
  }

  async function checkOut() {
    setBusy(true);
    try {
      const { data } = await api.post(`/appointments/${appointment.id}/checkout`);
      router.push(`/orders?ticket=${data.order.id}`);
    } catch (err) {
      toast.error(apiError(err, tp('checkoutFailed')));
      await onChanged();
      setBusy(false);
    }
  }

  async function remind(target: string) {
    const opened = await shareBillViaWhatsApp({
      businessName: tenant?.business_name || 'FloSalon',
      lines: [
        t('reminderText', { date: fullDate(localDate), time: time(appointment.starts_at) }),
        appointment.services.map((service) => service.name).join(', '),
      ],
    }, target).catch(() => false);
    if (!opened) toast.error(tb('whatsappFailed'));
  }

  return (
    <div className="space-y-4 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-medium">{fullDate(localDate)}</div>
          <div><bdi>{time(appointment.starts_at)} – {time(appointment.ends_at)}</bdi> ({tc('minutes', { count: number(appointment.duration_minutes) })})</div>
          <div className="text-[var(--muted-foreground)]">{appointment.staff_name}</div>
          {appointment.customer_phone && <bdi dir="ltr" className="text-[var(--muted-foreground)]">{appointment.customer_phone}</bdi>}
        </div>
        <Badge tone={STATUS_TONES[appointment.status]}>{t(`status.${appointment.status}`)}</Badge>
      </div>

      <div className="space-y-1">
        {appointment.services.map((service, index) => (
          <div key={index} className="flex justify-between gap-3">
            <span>{service.name}</span>
            <span>{money(service.price)}</span>
          </div>
        ))}
        <div className="flex justify-between border-t border-[var(--border)] pt-1 font-semibold">
          <span>{tp('subtotal')}</span>
          <span>{money(roundMoney(appointment.services.reduce((sum, service) => sum + service.price, 0)))}</span>
        </div>
      </div>

      {appointment.notes && <p className="whitespace-pre-wrap rounded-md bg-[var(--secondary)] p-3">{appointment.notes}</p>}

      {canManage && checkedOut && (
        <Button className="w-full" onClick={() => router.push(`/orders?ticket=${appointment.order_id}`)}>
          {t('openTicket')} <bdi>{appointment.order_number}</bdi>
        </Button>
      )}
      {canManage && !checkedOut && !freed && (
        <Button className="w-full" disabled={busy} onClick={checkOut}>{tp('checkout')}</Button>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {next.map((status) => (
          <Button key={status} variant={status === 'cancelled' ? 'destructive' : 'outline'} disabled={busy} onClick={() => setStatus(status)}>
            {t(`action.${status}`)}
          </Button>
        ))}
        {canManage && !checkedOut && !freed && <Button variant="outline" disabled={busy} onClick={onEdit}>{tc('edit')}</Button>}
        {canManage && appointment.status === 'booked' && phone && (
          <Button variant="outline" onClick={() => remind(phone)}><MessageCircle className="h-4 w-4" /> {t('reminder')}</Button>
        )}
      </div>
    </div>
  );
}
