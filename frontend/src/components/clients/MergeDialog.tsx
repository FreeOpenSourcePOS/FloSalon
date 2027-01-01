'use client';

/** Two cards of one person made into one: find the other, compare, choose which to keep. */
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { ClientCard } from '@shared/client-types';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { SearchInput } from '@/components/ui/search-input';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Customer } from '@/lib/types';
import { cn } from '@/lib/utils';
import { WarningBox } from './ClientAlerts';

export function MergeDialog({ card, onClose, onMerged }: { card: ClientCard; onClose: () => void; onMerged: (keptId: string) => void }) {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { money, number, date } = useFormat();
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<{ q: string; rows: Customer[] } | null>(null);
  const [other, setOther] = useState<ClientCard | null>(null);
  const [keep, setKeep] = useState(card.client.id);
  const [busy, setBusy] = useState(false);
  const q = search.trim();

  useEffect(() => {
    if (q.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      api.get('/customers', { params: { search: q, per_page: 9 } })
        .then(({ data }) => { if (current) setFound({ q, rows: data.data.filter((row: Customer) => row.id !== card.client.id).slice(0, 8) }); })
        .catch((err) => toast.error(apiError(err, tc('loadFailed'))));
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [q, card.client.id, apiError, tc]);

  async function choose(id: string) {
    try {
      setOther((await api.get<ClientCard>(`/clients/${id}/card`)).data);
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    }
  }

  async function merge() {
    setBusy(true);
    const gone = keep === card.client.id ? other!.client.id : card.client.id;
    try {
      await api.post('/clients/merge', { keep_id: keep, merge_id: gone });
      toast.success(t('merged'));
      onMerged(keep);
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  const rows = (one: ClientCard): [string, string | null | undefined][] => [
    [tc('phone'), one.client.phone],
    [tc('email'), one.client.email],
    [tc('address'), one.client.address],
    [t('since'), one.client.created_at && date(one.client.created_at)],
    [t('spent'), one.spending && money(one.spending.spent)],
    [t('points'), one.spending && number(one.spending.points)],
    [t('allergies'), one.health?.allergies],
  ];

  const results = q.length >= 2 && found?.q === q ? found.rows : null;

  return (
    <Modal open onClose={onClose} title={t('merge')} className="max-w-2xl">
      {!other ? (
        <div className="space-y-3">
          <SearchInput label={t('findOther')} value={search} onChange={setSearch} />
          {q.length >= 2 && !results && <Skeleton className="h-24 rounded-xl" />}
          {results && !results.length && <p role="status" className="text-sm text-muted-foreground">{t('noMatch')}</p>}
          {!!results?.length && (
            <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
              {results.map((row) => (
                <li key={row.id}>
                  <button type="button" onClick={() => void choose(row.id)} className="flex w-full justify-between gap-3 px-3.5 py-2.5 text-start text-sm outline-none transition-colors hover:bg-secondary focus-visible:bg-secondary">
                    <span className="truncate">{row.name}</span>
                    <bdi dir="ltr" className="text-muted-foreground">{row.phone}</bdi>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div role="radiogroup" aria-label={t('keepWhich')} className="grid gap-3 sm:grid-cols-2">
            {[card, other].map((one) => (
              <label key={one.client.id} className={cn('block cursor-pointer space-y-2 rounded-xl border p-3 text-sm', keep === one.client.id ? 'border-primary ring-1 ring-primary' : 'border-border')}>
                <span className="flex items-center gap-2 font-semibold">
                  <input type="radio" name="keep" className="size-4 accent-primary" checked={keep === one.client.id} onChange={() => setKeep(one.client.id)} />
                  <span className="min-w-0 break-words">{one.client.name}</span>
                </span>
                <span className="block text-xs font-medium text-muted-foreground">{keep === one.client.id ? t('kept') : t('removed')}</span>
                <span className="block space-y-1">
                  {rows(one).map(([label, value]) => (
                    <span key={label} className="flex justify-between gap-3">
                      <span className="text-muted-foreground">{label}</span>
                      <bdi className="min-w-0 break-words text-end">{value || '—'}</bdi>
                    </span>
                  ))}
                </span>
              </label>
            ))}
          </div>
          <WarningBox><p>{t('mergeText')}</p></WarningBox>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setOther(null)}>{tc('back')}</Button>
            <Button variant="destructive" disabled={busy} onClick={() => void merge()}>{t('mergeConfirm')}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
