'use client';

/** One client: warnings, visits, what is coming, health and formulas (docs/design/repeat-visits.md 1). */
import axios from 'axios';
import {
  ArrowLeft, Banknote, CalendarDays, CalendarPlus, Check, EllipsisVertical, Gift, History, Merge, ReceiptText, Ticket, TicketCheck, Trash2, UserRound,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { CardVisit, CardVisitsAnswer, ClientCard } from '@shared/client-types';
import { AlertLines, usePatchText, WarningBox } from '@/components/clients/ClientAlerts';
import { EraseDialog } from '@/components/clients/EraseDialog';
import { FormulaDialog, FormulaItem } from '@/components/clients/FormulaItem';
import { HealthTab } from '@/components/clients/HealthTab';
import { MergeDialog } from '@/components/clients/MergeDialog';
import { StatTile } from '@/components/dashboard/StatTile';
import { ClientHoldings } from '@/components/prepaid/ClientHoldings';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { SwitchRow } from '@/components/ui/switch';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { useCan } from '@/store/auth';

type Tab = 'visits' | 'coming' | 'health' | 'formulas';

export default function ClientCardPage() {
  // The desktop build is a static export, so the id is a query and is read under Suspense.
  return <Suspense fallback={<Skeleton className="h-64 rounded-2xl" />}><FromAddress /></Suspense>;
}

function FromAddress() {
  const id = useSearchParams().get('id') ?? '';
  return <CardView key={id} id={id} />;
}

function CardView({ id }: { id: string }) {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const ts = useTranslations('schedule');
  const tn = useTranslations('nav');
  const tcal = useTranslations('calendar');
  const apiError = useApiError();
  const router = useRouter();
  const { date } = useFormat();
  const canList = useCan('records.view-all');
  const canBook = useCan('appointments.manage');
  const canSell = useCan('orders.use');
  const canMerge = useCan('clients.merge');
  const canErase = useCan('customers.delete');
  const canPrepaid = useCan('prepaid.view');
  const [card, setCard] = useState<ClientCard | null>(null);
  const [failed, setFailed] = useState<'missing' | 'load' | null>(id ? null : 'missing');
  const [visits, setVisits] = useState<CardVisitsAnswer | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [tab, setTab] = useState<Tab>('visits');
  const [dialog, setDialog] = useState<'merge' | 'erase' | null>(null);

  /** Reads the card and the newest page of visits; a merge or a formula changes both. */
  const load = useCallback(async () => {
    if (!id) return;
    try {
      const [one, page] = await Promise.all([
        api.get<ClientCard>(`/clients/${encodeURIComponent(id)}/card`),
        api.get<CardVisitsAnswer>(`/clients/${encodeURIComponent(id)}/visits`),
      ]);
      setCard(one.data);
      setVisits(page.data);
      setFailed(null);
    } catch (err) {
      const missing = axios.isAxiosError(err) && err.response?.status === 404;
      setFailed(missing ? 'missing' : 'load');
      if (!missing) toast.error(apiError(err, tc('loadFailed')));
    }
  }, [id, apiError, tc]);

  useEffect(() => { void load(); }, [load]);

  async function more() {
    setMoreBusy(true);
    try {
      const { data } = await api.get<CardVisitsAnswer>(`/clients/${encodeURIComponent(id)}/visits`, { params: { before: visits!.next_before } });
      setVisits((old) => ({ visits: [...old!.visits, ...data.visits], next_before: data.next_before }));
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    }
    setMoreBusy(false);
  }

  const back = (
    <Link href={canList ? '/customers' : '/appointments'} className="inline-flex items-center gap-1.5 rounded text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
      <ArrowLeft aria-hidden="true" className="size-4 rtl:rotate-180" /> {canList ? tn('customers') : tn('appointments')}
    </Link>
  );

  if (!card) {
    return (
      <div className="mx-auto max-w-7xl space-y-4">
        {back}
        {failed === 'missing' && <EmptyState icon={UserRound} text={t('notFound')} />}
        {failed === 'load' && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            {tc('loadFailed')}
            <Button variant="outline" size="sm" onClick={() => { setFailed(null); void load(); }}>{ts('retry')}</Button>
          </div>
        )}
        {!failed && (
          <div role="status" aria-label={tc('loading')} className="space-y-4">
            <Skeleton className="h-16 rounded-2xl" />
            <Skeleton className="h-72 rounded-2xl" />
          </div>
        )}
      </div>
    );
  }

  const { client, health, spending } = card;
  const erased = !!client.erased_at;
  const tabs: { value: Tab; label: string }[] = [
    { value: 'visits', label: t('visits') },
    { value: 'coming', label: t('coming') },
    ...(health ? [{ value: 'health' as const, label: t('health') }] : []),
    { value: 'formulas', label: t('formulas') },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      {back}
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <h1 className="break-words text-2xl font-bold">{client.name}</h1>
          <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
            {client.phone && <bdi dir="ltr">{client.phone}</bdi>}
            {client.created_at && <span>{t('since')}: {date(client.created_at)}</span>}
          </p>
        </div>
        {!erased && (
          <div className="flex gap-2">
            {canBook && (
              <Button onClick={() => router.push(`/appointments?book=${encodeURIComponent(client.id)}`)}>
                <CalendarPlus aria-hidden="true" className="size-4" /> {tcal('book')}
              </Button>
            )}
            {canSell && (
              <Button variant="outline" onClick={() => router.push(`/pos?client=${encodeURIComponent(client.id)}`)}>
                <ReceiptText aria-hidden="true" className="size-4" /> {t('newTicket')}
              </Button>
            )}
            {(canMerge || canErase) && (
              <Menu>
                <MenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label={t('more')}><EllipsisVertical aria-hidden="true" className="size-4" /></Button>
                </MenuTrigger>
                <MenuContent align="end">
                  {canMerge && <MenuItem onSelect={() => setDialog('merge')}><Merge /> {t('merge')}</MenuItem>}
                  {canErase && <MenuItem destructive onSelect={() => setDialog('erase')}><Trash2 /> {t('erase')}</MenuItem>}
                </MenuContent>
              </Menu>
            )}
          </div>
        )}
      </div>

      {erased && <p role="status" className="rounded-xl bg-secondary px-3.5 py-2.5 text-sm">{t('wasErased')}</p>}
      <Banner card={card} />
      {canBook && !erased && client.no_follow_up !== undefined && (
        <NoFollowUp
          id={client.id}
          value={client.no_follow_up}
          onChange={(no_follow_up) => setCard((old) => old && { ...old, client: { ...old.client, no_follow_up } })}
        />
      )}
      {client.notes && <p className="whitespace-pre-wrap rounded-xl bg-secondary px-3.5 py-2.5 text-sm">{client.notes}</p>}

      <div className={spending ? 'grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]' : undefined}>
        <div className="min-w-0 space-y-3">
          <div className="overflow-x-auto"><Segmented label={client.name} value={tab} options={tabs} onChange={setTab} /></div>
          {tab === 'visits' && (
            <>
              <VisitList visits={visits?.visits ?? []} empty={t('noVisits')} onChanged={() => void load()} />
              {visits?.next_before && <Button variant="outline" disabled={moreBusy} onClick={() => void more()}>{t('olderVisits')}</Button>}
            </>
          )}
          {tab === 'coming' && <VisitList visits={card.coming} empty={t('noComing')} coming onChanged={() => void load()} />}
          {tab === 'health' && health && <HealthTab card={card} reload={load} />}
          {tab === 'formulas' && <Formulas card={card} reload={load} />}
        </div>
        {spending && (
          <aside className="min-w-0 space-y-3">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-1">
              <Spending spending={spending} />
            </div>
            {canPrepaid && <ClientHoldings customerId={client.id} />}
          </aside>
        )}
      </div>

      {dialog === 'merge' && (
        <MergeDialog
          card={card}
          onClose={() => setDialog(null)}
          onMerged={(kept) => {
            setDialog(null);
            if (kept === client.id) void load();
            else router.replace(`/customers/card?id=${encodeURIComponent(kept)}`);
          }}
        />
      )}
      {dialog === 'erase' && (
        <EraseDialog
          id={client.id}
          name={client.name}
          onClose={() => setDialog(null)}
          onErased={() => router.replace(canList ? '/customers' : '/appointments')}
        />
      )}
    </div>
  );
}

function NoFollowUp({ id, value, onChange }: { id: string; value: boolean; onChange: (value: boolean) => void }) {
  const t = useTranslations('daily');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [saving, setSaving] = useState(false);

  async function save(next: boolean) {
    if (saving) return;
    setSaving(true);
    try {
      await api.put(`/reminders/clients/${encodeURIComponent(id)}/no-follow-up`, { value: next });
      onChange(next);
      toast.success(tc('saved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    setSaving(false);
  }

  return (
    <div className="max-w-md">
      <SwitchRow id="no_follow_up" label={t('noFollowUpSwitch')} hint={t('noFollowUpHint')} checked={value} onChange={(next) => void save(next)} />
    </div>
  );
}

/** The allergy and the patch tests, above everything else. */
function Banner({ card }: { card: ClientCard }) {
  const t = useTranslations('clients');
  const patchText = usePatchText();
  const { date } = useFormat();
  const health = card.health;
  const status = card.patch_status ?? [];
  const passed = status.filter((row) => row.state === 'passed');
  const warnings = status.flatMap((row) => (row.state === 'passed' ? [] : [{ ...row, state: row.state }]));
  return (
    <>
      {(health?.allergies || health?.health_notes || warnings.length > 0) && (
        <WarningBox>
          {health && <AlertLines alert={health} />}
          {warnings.map((row) => <p key={row.category_id}>{patchText(row)}</p>)}
        </WarningBox>
      )}
      {passed.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {passed.map((row) => (
            <Badge key={row.category_id} tone="success">
              <Check aria-hidden="true" className="size-3" /> {t('passedUntil', { category: row.category_name, date: date(row.valid_until) })}
            </Badge>
          ))}
        </div>
      )}
    </>
  );
}

function Spending({ spending }: { spending: NonNullable<ClientCard['spending']> }) {
  const t = useTranslations('clients');
  const { money, number } = useFormat();
  return (
    <>
      <StatTile icon={Banknote} color="emerald" label={t('spent')} value={money(spending.spent)} />
      <StatTile icon={Gift} color="violet" label={t('points')} value={number(spending.points)} />
      {spending.prepaid_used > 0 && <StatTile icon={Ticket} color="blue" label={t('prepaidUsed')} value={money(spending.prepaid_used)} />}
      {spending.sessions_used > 0 && <StatTile icon={TicketCheck} color="amber" label={t('sessionsUsed')} value={number(spending.sessions_used)} />}
    </>
  );
}

function VisitList({ visits, empty, coming, onChanged }: { visits: CardVisit[]; empty: string; coming?: boolean; onChanged: () => void }) {
  const t = useTranslations('clients');
  const { money, date, dateTime, number } = useFormat();
  if (!visits.length) return <EmptyState icon={coming ? CalendarDays : History} text={empty} />;
  return (
    <ul className="space-y-2">
      {visits.map((visit) => (
        <li key={visit.appointment_id ?? `order-${visit.order_id}`}>
          <Card className="space-y-2 p-4 text-sm">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold">{coming ? dateTime(visit.at) : date(visit.business_date)}</p>
                {visit.services.map((service, index) => (
                  <p key={index}>
                    {service.name}
                    <span className="text-muted-foreground">
                      {[service.staff_name, service.resource_name].filter(Boolean).map((part) => ` · ${part}`)}
                    </span>
                  </p>
                ))}
                {visit.products.length > 0 && (
                  <p className="text-muted-foreground">
                    {t('bought', { items: visit.products.map((item) => (item.quantity > 1 ? `${item.name} ×${number(item.quantity)}` : item.name)).join(', ') })}
                  </p>
                )}
              </div>
              {visit.amount !== undefined && !coming && <span className="whitespace-nowrap font-semibold tabular-nums">{money(visit.amount)}</span>}
            </div>
            {visit.formulas.map((formula) => <FormulaItem key={formula.id} formula={formula} onChanged={onChanged} />)}
          </Card>
        </li>
      ))}
    </ul>
  );
}

function Formulas({ card, reload }: { card: ClientCard; reload: () => Promise<void> }) {
  const t = useTranslations('clients');
  const canWrite = useCan('appointments.use') && !card.client.erased_at;
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-2">
      {canWrite && <Button variant="outline" onClick={() => setAdding(true)}>{t('newFormula')}</Button>}
      {!card.formulas.length && <EmptyState icon={History} text={t('noFormulas')} />}
      {card.formulas.map((formula) => <FormulaItem key={formula.id} formula={formula} onChanged={() => void reload()} />)}
      {adding && <FormulaDialog customerId={card.client.id} formula={null} onClose={() => setAdding(false)} onSaved={() => void reload()} />}
    </div>
  );
}
