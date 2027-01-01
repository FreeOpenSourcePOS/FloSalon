'use client';

import type { CountLineResponse, CountResponse } from '@shared/stock-types';
import { useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { LoadFailed } from '@/components/reminders/LoadFailed';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Check } from '@/components/ui/field';
import { Notice } from '@/components/ui/notice';
import { SearchInput } from '@/components/ui/search-input';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import { CountRow, type SaveState } from './CountRow';
import { Differences } from './Differences';
import { namesOf, refusalOf, useAlive } from './shared';

/** The open count: the list to walk round with, then the differences, then Finish. */
export function CountSheet({ id, onClosed }: { id: string; onClosed: () => Promise<void> }) {
  const t = useTranslations('stock');
  const tc = useTranslations('common');
  const tre = useTranslations('receipt');
  const apiError = useApiError();
  const { number, dateTime } = useFormat();
  const mayChange = useCan('stock.manage');
  const alive = useAlive();
  const url = `/stock/counts/${encodeURIComponent(id)}`;
  const { data, failed, reload } = useLiveGet<CountResponse>(url, ['stock']);
  const [search, setSearch] = useState('');
  // Taken when the filter is switched on, so that a row stays in place while it is being typed in.
  const [skip, setSkip] = useState<Set<string> | null>(null);
  const [again, setAgain] = useState<{ ids: Set<string>; names: string } | null>(null);
  const [states, setStates] = useState<Record<string, SaveState>>({});
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  // One product's numbers are saved in the order they were typed.
  const queue = useRef<Record<string, Promise<void>>>({});
  const latest = useRef<Record<string, number>>({});
  // What was typed while an earlier number of this screen was on its way follows that one: nobody else came between.
  const own = useRef<Record<string, { seen: Set<string | null>; now: string | null }>>({});

  const mark = (productId: string, state: SaveState) => {
    if (alive.current) setStates((now) => ({ ...now, [productId]: state }));
  };

  function save(productId: string, counted: number | null, seen: string | null) {
    const turn = (latest.current[productId] = (latest.current[productId] ?? 0) + 1);
    mark(productId, 'saving');
    queue.current[productId] = (queue.current[productId] ?? Promise.resolve()).then(async () => {
      let state: SaveState = 'saved';
      try {
        const before = own.current[productId] ?? { seen: new Set(), now: null };
        const from = before.seen.has(seen) ? before.now : seen;
        const { data: answer } = await api.put<CountLineResponse>(`${url}/lines/${encodeURIComponent(productId)}`, { counted, seen: from });
        before.seen.add(from);
        before.now = answer.line.counted_at;
        before.seen.delete(before.now);
        own.current[productId] = before;
        if (alive.current) await reload();
      } catch (error) {
        if (refusalOf(error)?.code === 'count_changed') {
          state = 'changed';
          delete own.current[productId];
          if (alive.current) await reload();
        } else {
          state = 'failed';
          toast.error(apiError(error, tc('saveFailed')));
        }
      }
      if (latest.current[productId] === turn) mark(productId, state);
    });
  }

  async function close(action: 'finish' | 'cancel') {
    if (action === 'cancel' && !confirm(t('cancelConfirm'))) return;
    setBusy(true);
    try {
      await api.post(`${url}/${action}`);
      if (action === 'finish') toast.success(t('countFinished'));
      await onClosed();
    } catch (error) {
      const refusal = refusalOf(error);
      if (alive.current && refusal?.code === 'recount') {
        setAgain({ ids: new Set(refusal.products?.map((product) => product.id)), names: namesOf(refusal) });
        setReview(false);
        setSearch('');
        setSkip(null);
      } else toast.error(apiError(error, tc('saveFailed')));
      await reload();
    }
    if (alive.current) setBusy(false);
  }

  if (!data) return failed ? <LoadFailed onRetry={() => void reload()} /> : <Skeleton className="h-64 rounded-2xl" />;

  const { count } = data;
  const counted = count.lines.filter((line) => line.counted !== null);
  const match = search.trim().toLocaleLowerCase();
  const isHidden = (productId: string, text: string) =>
    !!skip?.has(productId) || !!(again && !again.ids.has(productId)) || !text.toLocaleLowerCase().includes(match);
  const saving = Object.values(states).includes('saving');
  const unsaved = Object.values(states).includes('failed');
  const progress = t('progress', { count: number(counted.length), total: number(count.lines.length) });
  const heading = (
    <p className="me-auto text-sm">
      <span className="block font-semibold">{count.category_name ?? t('allTracked')}</span>
      <span className="text-muted-foreground">{t('startedBy', { time: dateTime(count.created_at), name: count.by_name ?? '—' })}</span>
      <span className="block" aria-live="polite">{progress}</span>
    </p>
  );

  if (!mayChange) {
    return (
      <div className="space-y-4">
        {heading}
        {failed && <LoadFailed onRetry={() => void reload()} />}
        <Differences lines={count.lines} value={count.value} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {heading}
        <Button variant="ghost" disabled={busy} onClick={() => void close('cancel')}>{t('cancelCount')}</Button>
        {/* One button both ways, so that the focus stays on it. */}
        <Button variant={review ? 'outline' : 'default'} disabled={busy} onClick={() => setReview(!review)}>
          {review ? t('backToCounting') : t('review')}
        </Button>
        {review && <Button disabled={busy || saving || unsaved || !counted.length} onClick={() => void close('finish')}>{t('finish')}</Button>}
      </div>

      {failed && <LoadFailed onRetry={() => void reload()} />}
      {unsaved && <Notice role="status"><span className="min-w-0 flex-1">{t('unsaved')}</span></Notice>}

      {review && (
        <>
          {counted.length < count.lines.length && (
            <p className="text-sm text-muted-foreground">{t('leftUnchanged', { count: number(count.lines.length - counted.length) })}</p>
          )}
          {counted.length > 0 && <Differences lines={count.lines} value={count.value} />}
        </>
      )}

      {/* Stays while reviewing, so that a number that could not be saved is not lost. */}
      <div hidden={review} className="space-y-4">
        {again && (
          <Notice role="status">
            <span className="min-w-0 flex-1">{t('countAgain', { names: again.names })}</span>
            <Button size="sm" variant="outline" onClick={() => setAgain(null)}>{t('showAll')}</Button>
          </Notice>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <SearchInput label={t('search')} value={search} onChange={setSearch} className="w-full max-w-sm" />
          <Check
            id="count_not_counted" label={t('notCounted')} checked={!!skip}
            onChange={(on) => setSkip(on ? new Set(counted.map((line) => line.product_id)) : null)}
          />
        </div>
        <Card className="overflow-hidden">
          <p className="border-b border-border px-4 py-2 text-end text-xs text-muted-foreground">{tre('dayCounted')}</p>
          <ul className="divide-y divide-border">
            {count.lines.map((line) => (
              <CountRow
                key={line.product_id}
                line={line}
                state={states[line.product_id]}
                again={!!again?.ids.has(line.product_id)}
                hidden={isHidden(line.product_id, `${line.product_name} ${line.sku ?? ''}`)}
                onSave={(value, seen) => save(line.product_id, value, seen)}
                onInvalid={() => mark(line.product_id, 'failed')}
              />
            ))}
          </ul>
          {count.lines.every((line) => isHidden(line.product_id, `${line.product_name} ${line.sku ?? ''}`)) && (
            <p className="p-6 text-center text-sm text-muted-foreground">{tc('noResults')}</p>
          )}
        </Card>
      </div>
    </div>
  );
}
