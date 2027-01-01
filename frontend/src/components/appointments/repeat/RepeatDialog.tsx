'use client';

/** Repeats a saved visit, or adds more to its series. */
import { useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { SeriesResult } from '@shared/daily-types';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Visit } from '@/lib/types';
import { useFailure } from '../api';
import type { Schedule } from '../model';
import { PatternFields } from './PatternFields';
import { SeriesDates } from './SeriesDates';
import { usePattern } from './usePattern';
import { useSeries } from './useSeries';

interface Props {
  visit: Visit;
  schedule: Schedule;
  reload: () => Promise<void>;
  onClose: () => void;
}

function RepeatForm({ visit, schedule, reload, onClose, busy, setBusy }: Props & { busy: boolean; setBusy: (busy: boolean) => void }) {
  const t = useTranslations('repeat');
  const tc = useTranslations('common');
  const failure = useFailure();
  const { number } = useFormat();
  const pattern = usePattern(schedule, visit.series?.total);
  // Added ones follow the last of the series, and dates that have passed are left out: this is the earliest the last one can be.
  const { last, beyond } = pattern.reach(visit.business_date);
  const series = useSeries(pattern.rule && !beyond ? { id: visit.id, repeat: pattern.rule } : null);
  const off = busy || !series.ready || !series.kept;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (off) return;
    setBusy(true);
    try {
      const { data } = await api.post<{ series: SeriesResult }>(`/appointments/${visit.id}/repeat`, { ...pattern.rule!, ...series.chosen });
      toast.success(t('booked', { booked: number(data.series.changed), skipped: number(data.series.skipped) }));
      onClose();
      void reload();
    } catch (err) {
      if (!series.refuse(err)) toast.error(failure(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 text-sm">
      <PatternFields pattern={pattern} last={series.dates?.at(-1)?.date ?? (pattern.added ? undefined : last)} beyond={beyond} />
      <SeriesDates series={series} mode="add" />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{tc('close')}</Button>
        <Button type="submit" disabled={off}>{t('addDates')}</Button>
      </div>
    </form>
  );
}

export function RepeatDialog({ open, ...props }: Props & { open: boolean }) {
  const t = useTranslations('repeat');
  const [busy, setBusy] = useState(false);
  const close = () => { setBusy(false); props.onClose(); };
  return (
    // Stays open while saving, so that the answer is seen.
    <Modal open={open} onClose={() => { if (!busy) close(); }} title={t(props.visit.series ? 'addMore' : 'title')}>
      {open && <RepeatForm {...props} onClose={close} busy={busy} setBusy={setBusy} />}
    </Modal>
  );
}
