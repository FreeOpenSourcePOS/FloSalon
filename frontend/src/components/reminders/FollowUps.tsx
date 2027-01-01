'use client';

/** Clients who missed a visit or have not been back (docs/design/daily-running.md 1.2). */
import { EllipsisVertical, MessageCircle, UserCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { FollowUpRow, FollowUpsAnswer } from '@shared/daily-types';
import { keepFocus, useMadeToday, useMessageNote, useMessageText, useSendMessage, type MessageText } from '@/components/messages/useMessageText';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { SwitchRow } from '@/components/ui/switch';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import { cn } from '@/lib/utils';
import { useAuthStore, useCan } from '@/store/auth';
import { LoadFailed } from './LoadFailed';

export function FollowUps() {
  const t = useTranslations('daily');
  const tcal = useTranslations('calendar');
  const tn = useTranslations('nav');
  const { number } = useFormat();
  const { data, failed, reload } = useLiveGet<FollowUpsAnswer>('/reminders/follow-ups');
  const [showHidden, setShowHidden] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  const text = useMessageText();
  const hidden = data?.rows.filter((row) => row.hidden).length ?? 0;
  const rows = data?.rows.filter((row) => showHidden || !row.hidden) ?? [];

  async function changed() {
    await reload();
    keepFocus(section.current);
  }

  return (
    <div ref={section} tabIndex={-1} className="space-y-3 outline-none">
      {(hidden > 0 || showHidden) && (
        <div className="max-w-md">
          <SwitchRow id="follow_ups_hidden" label={t('showFollowedUp', { count: number(hidden) })} checked={showHidden} onChange={setShowHidden} />
        </div>
      )}
      {failed && <LoadFailed onRetry={() => void reload()} />}
      {(data || !failed) && (
        <DataTable
          columns={[{ label: tcal('client') }, { label: tcal('reason') }, { label: tn('services') }, { label: '' }]}
          loading={!data}
          empty={!rows.length}
          icon={UserCheck}
          emptyText={t('noFollowUps')}
        >
          {rows.map((row) => <Row key={row.customer_id} row={row} text={text} changed={changed} />)}
        </DataTable>
      )}
    </div>
  );
}

function Row({ row, text, changed }: { row: FollowUpRow; text: MessageText | null; changed: () => Promise<void> }) {
  const t = useTranslations('daily');
  const tcal = useTranslations('calendar');
  const tb = useTranslations('board');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const router = useRouter();
  const { date } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const canOpenCard = useCan('customers.use');
  const send = useSendMessage();
  const note = useMessageNote();
  const madeToday = useMadeToday();
  const [busy, setBusy] = useState(false);
  const phone = toE164(row.customer_phone, country);
  const message = row.message;

  async function run(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    await changed();
    setBusy(false);
  }

  const followUp = () => void run(() => send(phone!, text!('follow_up', {
    client: row.customer_name,
    date: date(row.last_date),
    services: row.services.join(', '),
  }), { kind: 'follow_up', how: 'whatsapp', customer_id: row.customer_id }));

  const setNoFollowUp = (value: boolean) => api.put(`/reminders/clients/${encodeURIComponent(row.customer_id)}/no-follow-up`, { value });

  function doNotMessage() {
    void run(async () => {
      await setNoFollowUp(true);
      // The row is gone by now, so the way back is here.
      toast((shown) => (
        <span className="flex items-center gap-3">
          {t('notFollowedUp', { name: row.customer_name })}
          <Button size="sm" variant="outline" onClick={() => {
            toast.dismiss(shown.id);
            void setNoFollowUp(false).then(changed).catch((err) => toast.error(apiError(err, tc('saveFailed'))));
          }}>
            {tcal('undo')}
          </Button>
        </span>
      ), { duration: 8000 });
    });
  }

  return (
    <tr aria-busy={busy} className={cn(busy && 'opacity-60')}>
      <td className="min-w-40">
        <div className="font-medium">
          {canOpenCard ? (
            <Link href={`/customers/card?id=${encodeURIComponent(row.customer_id)}`} className="rounded underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
              {row.customer_name}
            </Link>
          ) : row.customer_name}
        </div>
        <div className="text-xs text-muted-foreground"><bdi dir="ltr">{row.customer_phone}</bdi></div>
      </td>
      <td className="min-w-40">
        <div>{t(row.reason === 'missed' ? 'missedOn' : 'lastHere', { date: date(row.last_date) })}</div>
        {message && <div className="text-xs text-muted-foreground">{note(message)}</div>}
      </td>
      <td className="min-w-32">
        <div>{row.services.join(', ')}</div>
        {row.staff_name && <div className="text-xs text-muted-foreground">{row.staff_name}</div>}
      </td>
      <td>
        <div className="flex items-center justify-end gap-2">
          {phone && (
            <Button size="sm" variant={row.hidden ? 'outline' : 'default'} disabled={!text} onClick={followUp}>
              <MessageCircle aria-hidden="true" className="size-4" /> {t('message')}
            </Button>
          )}
          <Menu>
            <MenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label={tb('actionsFor', { name: row.customer_name })}>
                <EllipsisVertical aria-hidden="true" className="size-4" />
              </Button>
            </MenuTrigger>
            <MenuContent align="end">
              {!row.hidden && (
                <MenuItem onSelect={() => void run(() => api.post('/reminders/messages', { kind: 'follow_up', how: 'other', customer_id: row.customer_id }))}>
                  {t('markDone')}
                </MenuItem>
              )}
              {message && madeToday(message) && (
                <MenuItem onSelect={() => void run(() => api.delete(`/reminders/messages/${message.id}`))}>{tcal('undo')}</MenuItem>
              )}
              <MenuItem onSelect={() => router.push(`/appointments?book=${encodeURIComponent(row.customer_id)}`)}>{tcal('book')}</MenuItem>
              <MenuItem onSelect={doNotMessage}>{t('doNotMessage')}</MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </td>
    </tr>
  );
}
