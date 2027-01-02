'use client';

import type { CountList, CountResponse, StockCount } from '@shared/stock-types';
import { ClipboardList } from 'lucide-react';
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { LoadFailed } from '@/components/reminders/LoadFailed';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable } from '@/components/ui/data-table';
import { Field } from '@/components/ui/field';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import api from '@/lib/api';
import type { Category } from '@/lib/types';
import { useCan } from '@/store/auth';
import { CountSheet } from './CountSheet';
import { Differences } from './Differences';
import { refusalOf, useAlive } from './shared';

/** `linked` opens that finished count, from the history. */
export function CountsTab({ linked, onLinkDone }: { linked: string | null; onLinkDone: () => void }) {
  const t = useTranslations('stock');
  const tv = useTranslations('calendar');
  const tpay = useTranslations('pay');
  const tc = useTranslations('common');
  const tre = useTranslations('receipt');
  const { number, dateTime } = useFormat();
  const mayChange = useCan('stock.manage');
  const { data, failed, reload } = useLiveGet<CountList>('/stock/counts', ['stock']);
  const [chosen, setChosen] = useState(linked);
  const open = data?.counts.find((count) => count.status === 'open');
  const past = data?.counts.filter((count) => count.status !== 'open') ?? [];
  const shown = past.find((count) => count.id === chosen);
  const status = (count: StockCount) => (count.status === 'finished' ? t('finished') : tv('status.cancelled'));

  if (!data) return failed ? <LoadFailed onRetry={() => void reload()} /> : <Skeleton className="h-64 rounded-2xl" />;

  return (
    <div className="space-y-4">
      {failed && <LoadFailed onRetry={() => void reload()} />}
      {open ? <CountSheet key={open.id} id={open.id} onClosed={reload} /> : mayChange && <StartCount onStarted={reload} />}

      {(past.length > 0 || (!open && !mayChange)) && (
        <>
          <h2 className="text-lg font-semibold">{t('earlierCounts')}</h2>
          <DataTable
            loading={false}
            empty={!past.length}
            icon={ClipboardList}
            emptyText={t('noCounts')}
            columns={[{ label: tv('date') }, { label: t('whatCounted') }, { label: tre('dayCounted'), end: true }, { label: tc('status') }, { label: tpay('who') }]}
          >
            {past.map((count) => (
              <tr key={count.id} className="cursor-pointer" onClick={() => setChosen(count.id)}>
                <td className="whitespace-nowrap">
                  <button type="button" className="rounded font-medium outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
                    <bdi>{dateTime(count.created_at)}</bdi>
                  </button>
                </td>
                <td>{count.category_name ?? t('allTracked')}</td>
                <td className="text-end tabular-nums">{number(count.counted)}</td>
                <td><Badge tone={count.status === 'finished' ? 'success' : 'neutral'}>{status(count)}</Badge></td>
                <td>{count.finished_by_name ?? '—'}</td>
              </tr>
            ))}
          </DataTable>
        </>
      )}
      {shown && <PastCount count={shown} onClose={() => { setChosen(null); if (linked) onLinkDone(); }} />}
    </div>
  );
}

function StartCount({ onStarted }: { onStarted: () => Promise<void> }) {
  const t = useTranslations('stock');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const alive = useAlive();
  const [categories, setCategories] = useState<Category[]>([]);
  const [category, setCategory] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    api.get<{ categories: Category[] }>('/categories')
      .then((res) => { if (current) setCategories(res.data.categories.filter((item) => item.is_active)); })
      .catch((error) => { if (current) toast.error(apiError(error, tc('loadFailed'))); });
    return () => { current = false; };
  }, [apiError, tc]);

  async function start(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post('/stock/counts', { category_id: category || null });
    } catch (error) {
      // Somebody else started one: reading the list again shows it.
      if (refusalOf(error)?.code !== 'count_open') toast.error(apiError(error, tc('saveFailed')));
    }
    await onStarted();
    if (alive.current) setBusy(false);
  }

  return (
    <Card className="p-5">
      <form onSubmit={start} className="flex flex-wrap items-end gap-3">
        <Field label={t('whatCounted')} htmlFor="count_category" className="w-72 max-w-full">
          <Select id="count_category" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">{t('allTracked')}</option>
            {categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </Field>
        <Button type="submit" disabled={busy}>{t('startCount')}</Button>
      </form>
    </Card>
  );
}

function PastCount({ count, onClose }: { count: StockCount; onClose: () => void }) {
  const t = useTranslations('stock');
  const { dateTime } = useFormat();
  const { data, failed, reload } = useLiveGet<CountResponse>(`/stock/counts/${encodeURIComponent(count.id)}`, ['stock']);
  return (
    <Modal open onClose={onClose} title={count.category_name ?? t('allTracked')} className="max-w-3xl">
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground"><bdi>{dateTime(count.created_at)}</bdi></p>
        {failed && <LoadFailed onRetry={() => void reload()} />}
        {!data && !failed && <Skeleton className="h-40" />}
        {data && <Differences lines={data.count.lines} value={data.count.value} />}
      </div>
    </Modal>
  );
}
