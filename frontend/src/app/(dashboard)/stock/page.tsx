'use client';

/** Stock of the products (docs/design/stock-reports-phones.md 1). The tab, and what a link opens, are in the address. */
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { useTranslations } from 'use-intl';
import { CountsTab } from '@/components/stock/CountsTab';
import { HistoryTab } from '@/components/stock/HistoryTab';
import { PurchasesTab } from '@/components/stock/PurchasesTab';
import { StockTab } from '@/components/stock/StockTab';
import { PageHeader } from '@/components/ui/page-header';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';

const TABS = ['stock', 'history', 'purchases', 'counts'] as const;
type Tab = (typeof TABS)[number];

export default function StockPage() {
  // The desktop build is a static export, so the query is read under Suspense.
  return <Suspense fallback={<Skeleton className="h-64 rounded-2xl" />}><Stock /></Suspense>;
}

function Stock() {
  const t = useTranslations('stock');
  const th = useTranslations('calendar.history');
  const router = useRouter();
  const query = useSearchParams();
  const linked = query.get('tab') as Tab;
  const tab = TABS.includes(linked) ? linked : 'stock';
  const names: Record<Tab, string> = { stock: t('title'), history: th('title'), purchases: t('purchases'), counts: t('counts') };

  const go = (next: Tab, extra: Record<string, string> = {}) =>
    router.replace(`/stock?${new URLSearchParams({ tab: next, ...extra })}`, { scroll: false });

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader title={t('title')} />
      <div className="max-w-full overflow-x-auto">
        <Segmented<Tab> label={t('title')} value={tab} options={TABS.map((value) => ({ value, label: names[value] }))} onChange={(next) => go(next)} />
      </div>
      {tab === 'stock' && (
        <StockTab linked={query.get('product')} onLinkDone={() => go('stock')} onHistory={(product) => go('history', { product })} />
      )}
      {tab === 'history' && <HistoryTab productId={query.get('product') ?? ''} />}
      {tab === 'purchases' && <PurchasesTab linked={query.get('purchase')} onLinkDone={() => go('purchases')} />}
      {tab === 'counts' && <CountsTab linked={query.get('count')} onLinkDone={() => go('counts')} />}
    </div>
  );
}
