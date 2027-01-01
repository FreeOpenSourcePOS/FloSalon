'use client';

/** One package, membership or voucher at the side of the screen: what is left, its history and what may be done. */
import type { HoldingEntriesAnswer, PrepaidEntryReason } from '@shared/prepaid-types';
import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import type { ActionProps } from './ActionForm';
import { AdjustForm, CheckPanel, ExtendForm, GiveBackForm, ReasonForm, ShareForm } from './actions';
import { StatusBadge, useHolderName, useLeftText } from './holding';
import { RefundForm } from './RefundForm';
import { Send, useShare } from './Send';

type Action = 'extend' | 'share' | 'giveBack' | 'adjust' | 'refund' | 'cancel' | 'reissue' | 'check';

const ENTRY_KEYS = {
  sold: 'entryBought', used: 'entryUsed', give_back: 'entryGivenBack', refund: 'entryRefund', cancel: 'entryClosed',
  adjust: 'entryAdjust', transfer: 'entryTransfer',
} as const satisfies Record<PrepaidEntryReason, string>;

export function HoldingDrawer({ id, onClose, onShow, onChanged }: {
  id: string; onClose: () => void; onShow: (id: string) => void; onChanged: () => void;
}) {
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const [data, setData] = useState<HoldingEntriesAnswer | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setData((await api.get<HoldingEntriesAnswer>(`/prepaid/${encodeURIComponent(id)}`)).data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const shown = data?.holding.id === id ? data : null;
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 animate-in fade-in-0" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-y-0 end-0 z-50 flex w-full flex-col border-s border-border bg-card text-card-foreground shadow-xl outline-none animate-in fade-in-0 sm:w-[28rem]"
        >
          <div className="flex items-center justify-between gap-3 border-b border-border py-3 pe-3 ps-5">
            <Dialog.Title className="min-w-0 truncate text-lg font-semibold">{shown?.holding.name ?? tc('loading')}</Dialog.Title>
            <Dialog.Close
              aria-label={tc('close')}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <X className="size-4" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {shown ? (
              <Body
                key={id} data={shown} reload={async () => { await load(); onChanged(); }}
                onDone={(next) => { onChanged(); if (next === id) void load(); else onShow(next); }}
              />
            ) : failed ? (
              <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
                {tc('loadFailed')}
                <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
              </p>
            ) : <div className="space-y-3"><Skeleton className="h-28 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-end">{children}</dd>
    </div>
  );
}

function Body({ data, reload, onDone }: { data: HoldingEntriesAnswer; reload: () => Promise<void>; onDone: (id: string) => void }) {
  const t = useTranslations('prepaid');
  const { money, date } = useFormat();
  const leftText = useLeftText();
  const holderName = useHolderName();
  const [action, setAction] = useState<Action | null>(null);
  const may = {
    use: useCan('prepaid.use'), adjust: useCan('prepaid.adjust'), cancel: useCan('prepaid.cancel'), refund: useCan('refunds.create'),
  };
  const { holding: held, entries } = data;
  const voucher = held.kind === 'voucher';
  const active = held.status === 'active';
  const done = (next: string) => { setAction(null); onDone(next); };
  const props: ActionProps = { held, reload, onDone: done, onClose: () => setAction(null) };

  const actions = ([
    ['extend', may.adjust && active],
    ['share', may.use && !voucher && (active || held.status === 'pending')],
    ['giveBack', may.adjust && (active || held.status === 'cancelled')],
    ['adjust', may.adjust && active],
    ['refund', may.adjust && may.refund && active && !!held.sale_bill_id],
    ['cancel', may.cancel && active],
    ['reissue', may.adjust && voucher && active],
    ['check', may.adjust],
  ] as const).filter(([, allowed]) => allowed);

  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-lg font-semibold">{leftText(held)}</p>
          <StatusBadge held={held} />
        </div>
        <dl className="space-y-1">
          <Row label={t('client')}>{holderName(held)}</Row>
          {held.buyer_name && held.buyer_customer_id !== held.customer_id && <Row label={t('boughtBy')}>{held.buyer_name}</Row>}
          {held.code && <Row label={t('code')}><bdi dir="ltr" className="font-mono">{held.code}</bdi></Row>}
          <Row label={t('price')}>{money(held.price)}</Row>
          <Row label={t('validTo')}>{held.ends_on ? date(held.ends_on) : t('noEnd')}</Row>
          {held.people.length > 0 && <Row label={t('sharedWith')}>{held.people.map((person) => person.name).join(', ')}</Row>}
        </dl>
        {held.groups.length > 0 && (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {held.groups.map((group) => (
              <li key={group.index} className="flex justify-between gap-3 px-3.5 py-2">
                <span className="min-w-0">{group.service_names.join(', ')}</span>
                <span className="whitespace-nowrap font-semibold tabular-nums">
                  {t('sessionsLeft', { left: String(group.sessions_left), total: String(group.sessions_sold) })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {held.replaced_by && <Button variant="outline" onClick={() => onDone(held.replaced_by!)}>{t('reissue')}</Button>}
      {active && may.use && <HoldingSend id={held.id} version={held.version} voucher={voucher} />}
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {actions.map(([name]) => (
            <Button key={name} size="sm" variant={action === name ? 'default' : 'outline'} aria-expanded={action === name} onClick={() => setAction(action === name ? null : name)}>
              {t(name)}
            </Button>
          ))}
        </div>
      )}
      {action === 'extend' && <ExtendForm {...props} />}
      {action === 'share' && <ShareForm {...props} />}
      {action === 'giveBack' && <GiveBackForm {...props} entries={entries} />}
      {action === 'adjust' && <AdjustForm {...props} />}
      {action === 'refund' && <RefundForm {...props} />}
      {(action === 'cancel' || action === 'reissue') && <ReasonForm key={action} {...props} action={action} />}
      {action === 'check' && <CheckPanel {...props} />}

      <History data={data} />
    </div>
  );
}

function HoldingSend({ id, version, voucher }: { id: string; version: number; voucher: boolean }) {
  const { answer } = useShare(id, version);
  return <Send id={id} answer={answer} printCopy={voucher} />;
}

function History({ data: { holding: held, entries } }: { data: HoldingEntriesAnswer }) {
  const t = useTranslations('prepaid');
  const { money, date, number } = useFormat();
  // A closing line that closed nothing says nothing.
  // A refund has an entry for each group of sessions; the money went back once.
  const rows = entries.filter((entry, index) => (entry.reason !== 'cancel' || entry.sessions || entry.amount)
    && (entry.reason !== 'refund' || entries.findIndex((other) => other.reason === 'refund' && other.refund_id === entry.refund_id) === index))
    .reverse();
  if (!rows.length) return null;
  const signed = (value: number, text: string) => `\u200E${value > 0 ? '+' : '−'}${text}`;
  return (
    <section>
      <h3 className="mb-1 font-semibold">{t('history')}</h3>
      <ul className="divide-y divide-border">
        {rows.map((entry) => (
          <li key={entry.id} className="py-2">
            <div className="flex justify-between gap-3">
              <span className="font-medium">{t(ENTRY_KEYS[entry.reason])}</span>
              <span className="whitespace-nowrap tabular-nums">
                {entry.reason === 'refund' ? <bdi>{money(entry.refund_total ?? Math.abs(entry.amount))}</bdi>
                  : entry.sessions !== 0 ? t('sessionsChange', { count: signed(entry.sessions, number(Math.abs(entry.sessions))) })
                  : held.kind === 'voucher' && entry.amount !== 0 ? <bdi>{signed(entry.amount, money(Math.abs(entry.amount)))}</bdi> : null}
              </span>
            </div>
            <p className="break-words text-xs text-muted-foreground">
              {[
                date(entry.business_date),
                // A use names the service done, not every service it could have been.
                entry.reason === 'used' || entry.reason === 'give_back' ? entry.service_name
                  : entry.reason !== 'refund' && entry.group_index !== null && held.groups[entry.group_index]?.service_names.join(', '),
                entry.bill_number && t('bill', { number: entry.bill_number }), entry.created_by_name, entry.note,
              ].filter(Boolean).join(' · ')}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
