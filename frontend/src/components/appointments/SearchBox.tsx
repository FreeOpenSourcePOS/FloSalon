'use client';

/** Name, phone, token or ticket number, over all dates, newest first. */
import { useEffect, useState, type Ref } from 'react';
import { useTranslations } from 'use-intl';
import { Input } from '@/components/ui/input';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Visit } from '@/lib/types';
import { stageKey } from './status';

export function SearchBox({ inputRef, onPick }: { inputRef: Ref<HTMLInputElement>; onPick: (visit: Visit) => void }) {
  const t = useTranslations('calendar');
  const tc = useTranslations('common');
  const { dateTime } = useFormat();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ q: string; visits: Visit[] }>({ q: '', visits: [] });
  const wanted = q.trim();

  useEffect(() => {
    if (!wanted) return;
    let current = true;
    const timer = setTimeout(() => {
      api.get('/appointments', { params: { q: wanted } })
        .then(({ data }) => { if (current) setFound({ q: wanted, visits: data.appointments }); })
        .catch(() => { if (current) setFound({ q: wanted, visits: [] }); });
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [wanted]);

  function pick(visit: Visit) {
    setQ('');
    onPick(visit);
  }

  return (
    <div className="relative w-64 max-w-full">
      <Input
        ref={inputRef}
        type="search"
        aria-label={t('search')}
        placeholder={t('search')}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setQ(''); }
          if (e.key === 'Enter' && found.q === wanted && found.visits[0]) pick(found.visits[0]);
        }}
      />
      {wanted && found.q === wanted && (
        <div className="absolute end-0 top-full z-40 mt-1 max-h-96 w-80 overflow-y-auto rounded-xl border border-border bg-card shadow-lg">
          {!found.visits.length && <p role="status" className="p-3 text-sm text-muted-foreground">{tc('noResults')}</p>}
          {found.visits.map((visit) => (
            <button key={visit.id} type="button" onClick={() => pick(visit)} className="block w-full px-3 py-2 text-start text-sm outline-none hover:bg-secondary focus-visible:bg-secondary">
              <span className="block truncate font-medium">{visit.customer_name}{visit.token !== null && ` · #${visit.token}`}</span>
              <span className="block truncate text-xs text-muted-foreground">
                <bdi>{dateTime(visit.starts_at)}</bdi> · {t(stageKey(visit.visit_status, visit.stage))} · {visit.lines.map((line) => line.name).join(', ')}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
