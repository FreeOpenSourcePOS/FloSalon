'use client';

/** Packages, memberships and gift vouchers, and who is due for renewal (docs/design/repeat-visits.md 2 to 5). */
import type { HoldingsAnswer, PrepaidHolding, PrepaidKind, Renewal, RenewalsAnswer } from '@shared/prepaid-types';
import { MessageCircle, Ticket } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { StatusBadge, useHolderName, useLeftText } from '@/components/prepaid/holding';
import { HoldingDrawer } from '@/components/prepaid/HoldingDrawer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { PageHeader } from '@/components/ui/page-header';
import { SearchInput } from '@/components/ui/search-input';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormat } from '@/hooks/useFormat';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import { shareBillViaWhatsApp } from '@/lib/whatsapp-share';
import { useAuthStore, useCan } from '@/store/auth';

type Tab = 'packages' | 'memberships' | 'vouchers' | 'renewals';
const KINDS: Record<Exclude<Tab, 'renewals'>, PrepaidKind> = { packages: 'package', memberships: 'membership', vouchers: 'voucher' };

export default function PrepaidPage() {
  // The desktop build is a static export, so the id is a query and is read under Suspense.
  return <Suspense fallback={<Skeleton className="h-64 rounded-2xl" />}><Prepaid /></Suspense>;
}

function Prepaid() {
  const t = useTranslations('prepaid');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const linked = useSearchParams().get('id');
  const [tab, setTab] = useState<Tab>('packages');
  const [search, setSearch] = useState('');
  const [list, setList] = useState<{ tab: Tab; rows: PrepaidHolding[] | Renewal[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(linked);
  const q = search.trim();

  const load = useCallback(async () => {
    try {
      let rows: PrepaidHolding[] | Renewal[];
      if (tab === 'renewals') {
        const { data } = await api.get<RenewalsAnswer>('/prepaid/renewals');
        const match = q.toLocaleLowerCase();
        rows = [...data.ending, ...data.ended].filter((row) => `${row.customer_name ?? ''} ${row.phone ?? ''}`.toLocaleLowerCase().includes(match));
      } else {
        rows = (await api.get<HoldingsAnswer>('/prepaid', { params: { kind: KINDS[tab], ...(q ? { q } : {}) } })).data.holdings;
      }
      setList({ tab, rows });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [tab, q]);

  useEffect(() => {
    const timer = setTimeout(load, q ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, q]);
  useLive(['tickets'], () => void load());

  const rows = list?.tab === tab ? list.rows : null;
  const tabs = (['packages', 'memberships', 'vouchers', 'renewals'] as const).map((value) => ({ value, label: t(value) }));

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHeader title={t('title')} />
      <div className="flex flex-wrap items-center gap-3">
        <div className="max-w-full overflow-x-auto"><Segmented<Tab> label={t('title')} value={tab} options={tabs} onChange={setTab} /></div>
        <SearchInput label={t('search')} value={search} onChange={setSearch} className="w-full max-w-sm" />
      </div>
      {failed ? (
        <p role="alert" className="flex items-center gap-3 text-sm text-destructive">
          {tc('loadFailed')}
          <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
        </p>
      ) : tab === 'renewals'
        ? <Renewals rows={rows as Renewal[] | null} onOpen={setOpen} />
        : <Holdings rows={rows} onOpen={setOpen} />}
      {open && <HoldingDrawer id={open} onClose={() => setOpen(null)} onShow={setOpen} onChanged={() => void load()} />}
    </div>
  );
}

/** A row opens from anywhere on it; the name is the button for the keyboard. */
function OpenRow({ held, onOpen, children }: { held: PrepaidHolding; onOpen: (id: string) => void; children: ReactNode }) {
  const holderName = useHolderName();
  return (
    <tr className="cursor-pointer" onClick={() => onOpen(held.id)}>
      <td>
        <button type="button" className="rounded text-start font-medium outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
          {holderName(held)}
        </button>
        {held.code && <bdi dir="ltr" className="block font-mono text-xs text-muted-foreground">{held.code}</bdi>}
      </td>
      <td>{held.name}</td>
      {children}
    </tr>
  );
}

function Holdings({ rows, onOpen }: { rows: PrepaidHolding[] | null; onOpen: (id: string) => void }) {
  const t = useTranslations('prepaid');
  const tc = useTranslations('common');
  const { date } = useFormat();
  const leftText = useLeftText();
  return (
    <DataTable
      loading={!rows} empty={rows?.length === 0} icon={Ticket} emptyText={t('empty')}
      columns={[{ label: t('client') }, { label: tc('name') }, { label: t('left') }, { label: t('validTo') }, { label: tc('status') }]}
    >
      {rows?.map((held) => (
        <OpenRow key={held.id} held={held} onOpen={onOpen}>
          <td className="tabular-nums">{leftText(held)}</td>
          <td className="whitespace-nowrap">{held.ends_on ? date(held.ends_on) : t('noEnd')}</td>
          <td><StatusBadge held={held} /></td>
        </OpenRow>
      ))}
    </DataTable>
  );
}

function Renewals({ rows, onOpen }: { rows: Renewal[] | null; onOpen: (id: string) => void }) {
  const t = useTranslations('prepaid');
  const tc = useTranslations('common');
  const tb = useTranslations('bill');
  const { date } = useFormat();
  const tenant = useAuthStore((state) => state.tenant);
  const maySend = useCan('prepaid.use');

  async function message(row: Renewal, phone: string) {
    const text = t(row.expired ? 'renewEnded' : 'renewSoon', { name: row.customer_name ?? '', plan: row.name, date: date(row.ends_on) });
    const opened = await shareBillViaWhatsApp({ businessName: tenant?.business_name || 'FloSalon', lines: [text] }, phone).catch(() => false);
    if (!opened) toast.error(tb('whatsappFailed'));
  }

  return (
    <DataTable
      loading={!rows} empty={rows?.length === 0} icon={Ticket} emptyText={t('empty')}
      columns={[{ label: t('client') }, { label: tc('name') }, { label: t('validTo') }, { label: tc('status') }, { label: '' }]}
    >
      {rows?.map((row) => {
        const phone = toE164(row.phone || '', tenant?.country || '');
        return (
          <OpenRow key={row.id} held={row} onOpen={onOpen}>
            <td className="whitespace-nowrap">{date(row.ends_on)}</td>
            <td><Badge tone={row.expired ? 'neutral' : 'warning'}>{row.expired ? t('ended') : t('ending')}</Badge></td>
            <td className="whitespace-nowrap text-end">
              {maySend && (phone ? (
                <Button
                  variant="outline" size="sm" aria-label={`${t('message')}: ${row.customer_name}`}
                  onClick={(event) => { event.stopPropagation(); void message(row, phone); }}
                >
                  <MessageCircle className="size-4" /> {t('message')}
                </Button>
              ) : <span className="text-xs text-muted-foreground">{t('noPhone')}</span>)}
            </td>
          </OpenRow>
        );
      })}
    </DataTable>
  );
}
