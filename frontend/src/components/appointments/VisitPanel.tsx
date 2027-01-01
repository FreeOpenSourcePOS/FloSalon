'use client';

/**
 * The open visit: client, services and everything that may be done now. What a role, the status or the time
 * does not allow has no button; the server checks again.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Contact, MessageCircle, Phone } from 'lucide-react';
import Link from 'next/link';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { REPEAT_LIMITS } from '@shared/daily-types';
import { statusRefusal } from '@shared/scheduling';
import type { VisitStatus } from '@shared/scheduling-types';
import { AlertNote } from '@/components/clients/ClientAlerts';
import { FormulaItem } from '@/components/clients/FormulaItem';
import { useMessageText, useSendMessage } from '@/components/messages/useMessageText';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import { Select } from '@/components/ui/select';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import type { Visit, VisitLine } from '@/lib/types';
import { shareBillViaWhatsApp } from '@/lib/whatsapp-share';
import { useAuthStore, useCan } from '@/store/auth';
import { History } from './History';
import { LineRow } from './LineRow';
import type { Choices, Schedule } from './model';
import { ReasonDialog, type Answer, type Asking } from './ReasonDialog';
import { RepeatDialog } from './repeat/RepeatDialog';
import { SeriesTag } from './repeat/SeriesTag';
import { stageKey, STATUS_ICONS, STATUS_TONES } from './status';
import { useAct } from './useAct';

const ACTIONS = [
  ['arrived', 'arrived'], ['confirmed', 'confirmed'], ['booked', 'booked'], ['in_service', 'reopen'],
  ['no_show', 'no_show'], ['cancelled', 'cancelled'],
] as const;

export function VisitPanel({ visit, schedule, choices, reload, onEdit, onBookAgain, onAddPerson, onFreed }: {
  visit: Visit;
  schedule: Schedule;
  choices: Choices;
  reload: () => Promise<void>;
  onEdit: () => void;
  onBookAgain: () => void;
  onAddPerson: () => void;
  /** After a cancel or a no-show. */
  onFreed: (before: Visit, after: Visit) => void;
}) {
  const t = useTranslations('calendar');
  const tc = useTranslations('common');
  const tb = useTranslations('bill');
  const tp = useTranslations('pos');
  const td = useTranslations('daily');
  const tcl = useTranslations('clients');
  const tr = useTranslations('repeat');
  const hasCard = useCan('customers.use') && !!visit.customer_id;
  const router = useRouter();
  const { fullDate, time, number, money, roundMoney } = useFormat();
  const tenant = useAuthStore((state) => state.tenant);
  const user = useAuthStore((state) => state.user);
  const canManage = useCan('appointments.manage');
  const canCancelItem = useCan('orders.item.cancel');
  const act = useAct(reload);
  const text = useMessageText();
  const send = useSendMessage();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [repeating, setRepeating] = useState(false);

  const status = visit.visit_status;
  const gone = status === 'cancelled' || status === 'no_show';
  const paid = visit.stage === 'paid' || visit.stage === 'part_paid';
  const tickets = visit.order_ids;
  const phone = toE164(visit.customer_phone || '', tenant?.country || '');
  const StatusIcon = STATUS_ICONS[status];
  const path = `/appointments/${visit.id}`;

  const allowed = (to: VisitStatus) => to !== status
    && (canManage || to === 'arrived')
    && !(to === 'arrived' && status === 'in_service')
    && !(to === 'in_service' && status !== 'done')
    && statusRefusal(
      { ...visit, customer_id: visit.customer_id ?? null, status },
      { to, actor: { can_manage: canManage, staff_id: user?.id ?? null }, now: new Date(), paid, cancelReason: 'client_cancelled' },
      { ...schedule, services: [], visits: [] },
    ) === null;

  const setStatus = (to: VisitStatus, answer?: Answer) => act.run((extra) => api.patch(`${path}/status`, {
    status: to, version: visit.version, ...(answer?.reason ? { reason: answer.reason } : {}), ...(answer?.note ? { note: answer.note } : {}), ...extra,
  }), ({ data }) => { toast.success(tc('saved')); onFreed(visit, data.appointment); });

  const action = (to: VisitStatus) => {
    if (to === 'cancelled') setAsking({ kind: 'cancel', later: visit.series?.later });
    else if (to === 'no_show') setAsking({ kind: 'no_show' });
    else void setStatus(to);
  };

  function answered(answer: Answer) {
    const asked = asking!;
    setAsking(null);
    if (answer.later) {
      return void act.run(
        () => api.post(`${path}/series/cancel`, { version: visit.version, reason: answer.reason, note: answer.note }),
        ({ data }) => {
          toast.success(tr('cancelled', { count: number(data.series.changed + 1) }));
          onFreed(visit, data.appointment);
        },
      );
    }
    if (asked.kind !== 'remove') return void setStatus(asked.kind === 'cancel' ? 'cancelled' : 'no_show', answer);
    void act.run(() => api.delete(`${path}/lines/${asked.lineId}`, { data: { version: visit.version, reason: answer.note } }));
  }

  const lineActions = (line: VisitLine) => {
    const mine = canManage || line.staff_id === user?.id;
    const url = `${path}/lines/${line.id}`;
    const open = !gone && visit.stage !== 'paid';
    return {
      onStart: open && mine && line.status === 'pending' && status !== 'done'
        ? () => void act.run((extra) => api.post(`${url}/start`, extra)) : undefined,
      onDone: open && mine && line.status === 'in_progress' ? () => void act.run(() => api.post(`${url}/done`, {})) : undefined,
      onUndo: open && canManage && (line.status === 'in_progress' || (line.status === 'done' && !!line.started_at))
        ? () => void act.run(() => api.post(`${url}/undo`, { version: visit.version })) : undefined,
      onRemove: open && canManage && visit.lines.length > 1 && (line.status === 'pending' || canCancelItem)
        ? () => setAsking({ kind: 'remove', lineId: line.id, name: line.name }) : undefined,
    };
  };

  const addService = (serviceId: string) => act.run((extra) => api.post(`${path}/lines`, {
    version: visit.version, lines: [{ service_id: serviceId, staff_id: 'any', after_previous: true }], ...extra,
  }));

  const checkOut = () => act.run(
    () => api.post(`${path}/checkout`, {}),
    ({ data }) => router.push(`/orders?ticket=${data.order.id}`),
  );

  async function whatsapp(lines: string[]) {
    const opened = await shareBillViaWhatsApp({ businessName: tenant?.business_name || 'FloSalon', lines }, phone!).catch(() => false);
    if (!opened) toast.error(tb('whatsappFailed'));
  }

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{fullDate(visit.business_date)}</p>
          <p className="text-muted-foreground"><bdi>{time(visit.starts_at)} – {time(visit.ends_at)}</bdi>{visit.token !== null && ` · #${visit.token}`}</p>
          <SeriesTag series={visit.series} className="text-muted-foreground" />
        </div>
        <Badge tone={STATUS_TONES[status]}><StatusIcon aria-hidden="true" className="size-3" /> {t(stageKey(status, visit.stage))}</Badge>
      </div>

      {!!visit.attention?.length && (
        <Notice>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{t('needsAttention')}</span>
            {visit.attention.map((type) => <span key={type} className="block">{t(`clash.${type}`)}</span>)}
          </span>
        </Notice>
      )}

      {!gone && <AlertNote alert={visit.client_alert ?? null} patchTests={visit.patch_warnings ?? []} />}
      {hasCard && (
        <Link href={`/customers/card?id=${visit.customer_id}`} className="inline-flex items-center gap-1.5 rounded font-medium underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <Contact aria-hidden="true" className="size-4" /> {tcl('openCard')}
        </Link>
      )}

      {phone && (
        <div className="flex flex-wrap items-center gap-2">
          <bdi dir="ltr" className="me-auto text-muted-foreground">{visit.customer_phone}</bdi>
          <Button variant="outline" size="sm" onClick={() => { window.location.href = `tel:${phone}`; }}>
            <Phone aria-hidden="true" className="size-4" /> {t('call')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => void whatsapp([])}>
            <MessageCircle aria-hidden="true" className="size-4" /> {t('whatsapp')}
          </Button>
        </div>
      )}
      {visit.client_record && (visit.client_record.no_shows > 0 || visit.client_record.late_cancels > 0) && (
        <p className="text-xs text-muted-foreground">
          {t('noShows', { count: visit.client_record.no_shows })} · {t('lateCancels', { count: visit.client_record.late_cancels })}
        </p>
      )}
      {visit.customer_notes && <p className="whitespace-pre-wrap rounded-xl bg-amber-100 px-3 py-2 text-amber-900 dark:bg-amber-950 dark:text-amber-200">{visit.customer_notes}</p>}
      {visit.notes && <p className="whitespace-pre-wrap rounded-xl bg-secondary px-3 py-2">{visit.notes}</p>}

      {visit.last_formula && !gone && <FormulaItem formula={visit.last_formula} appointmentId={visit.id} onChanged={() => void reload()} />}

      <div className="rounded-xl border border-border">
        <ul className="divide-y divide-border">
          {visit.lines.map((line) => <LineRow key={line.id} line={line} {...lineActions(line)} />)}
        </ul>
        {canManage && (
          <div className="flex items-center justify-between gap-3 rounded-b-xl border-t border-border bg-secondary px-3 py-2">
            <span className="font-semibold">{tb('total')}</span>
            <span className="text-base font-bold tabular-nums">{money(roundMoney(visit.lines.reduce((sum, line) => sum + (line.price ?? 0), 0)))}</span>
          </div>
        )}
      </div>

      {canManage && !gone && (
        <Select aria-label={t('addService')} value="" disabled={act.busy} onChange={(e) => void addService(e.target.value)}>
          <option value="">{t('addService')}</option>
          {choices.products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
        </Select>
      )}

      {canManage && tickets.map((id) => (
        <Button key={id} size="lg" className="w-full" onClick={() => router.push(`/orders?ticket=${id}`)}>
          {t('openTicket')} {id === visit.order_id && <bdi>{visit.order_number}</bdi>}
        </Button>
      ))}
      {canManage && !visit.order_id && !gone && (
        <Button size="lg" className="w-full" disabled={act.busy} onClick={() => void checkOut()}>{tp('checkout')}</Button>
      )}

      <div className="flex flex-wrap gap-2">
        {ACTIONS.filter(([to]) => !(to === 'booked' && gone) && allowed(to)).map(([to, label]) => (
          <Button key={to} variant="outline" size="sm" disabled={act.busy} className={to === 'cancelled' ? 'text-destructive' : undefined} onClick={() => action(to)}>
            {t(`action.${label}`)}
          </Button>
        ))}
        {canManage && gone && allowed('booked') && (
          <Button variant="outline" size="sm" disabled={act.busy} onClick={() => void setStatus('booked')}>{t('action.again')}</Button>
        )}
        {canManage && status === 'done' && <Button variant="outline" size="sm" onClick={onBookAgain}>{t('action.again')}</Button>}
        {canManage && !gone && visit.stage !== 'paid' && <Button variant="outline" size="sm" onClick={onEdit}>{tc('edit')}</Button>}
        {canManage && !gone && <Button variant="outline" size="sm" onClick={onAddPerson}>{t('addPerson')}</Button>}
        {canManage && !gone && !visit.group_id && (visit.series?.total ?? 0) < REPEAT_LIMITS.maxCount && (
          <Button variant="outline" size="sm" onClick={() => setRepeating(true)}>{tr(visit.series ? 'addMore' : 'title')}</Button>
        )}
        {canManage && phone && (status === 'booked' || status === 'confirmed') && (
          <Button variant="outline" size="sm" disabled={!text} onClick={() => void send(phone, text!('reminder', {
            client: visit.customer_name,
            date: fullDate(visit.local_start.slice(0, 10)),
            time: time(visit.starts_at),
            services: visit.lines.map((line) => line.name).join(', '),
          }), { kind: 'reminder', how: 'whatsapp', appointment_id: visit.id })}>
            {td('remind')}
          </Button>
        )}
      </div>

      {canManage && <History visitId={visit.id} version={visit.version} />}
      <ReasonDialog asking={asking} onAnswer={answered} onClose={() => setAsking(null)} />
      <RepeatDialog open={repeating} visit={visit} schedule={schedule} reload={reload} onClose={() => setRepeating(false)} />
      {act.dialog}
    </div>
  );
}
