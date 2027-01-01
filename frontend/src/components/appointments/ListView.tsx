'use client';

/** The visits of a range of dates as a table, filtered by status and person. */
import { CalendarDays, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { VISIT_STATUSES, type VisitStatus } from '@shared/scheduling-types';
import { Badge } from '@/components/ui/badge';
import { DataTable } from '@/components/ui/data-table';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useFormat } from '@/hooks/useFormat';
import type { Visit } from '@/lib/types';
import type { Schedule } from './model';
import { SeriesTag } from './repeat/SeriesTag';
import { stageKey, STATUS_TONES } from './status';

export interface Filters {
  /** Empty means the day shown elsewhere. */
  from: string;
  to: string;
  status: VisitStatus | '';
  staff: string;
}

export function ListView({ visits, schedule, filters, from, to, loading, selected, onFilter, onOpen }: {
  visits: Visit[];
  schedule: Schedule;
  filters: Filters;
  from: string;
  to: string;
  loading: boolean;
  selected: string | null;
  onFilter: (filters: Filters) => void;
  onOpen: (visit: Visit) => void;
}) {
  const t = useTranslations('calendar');
  const tc = useTranslations('common');
  const tn = useTranslations('nav');
  const ts = useTranslations('staff');
  const tcl = useTranslations('clients');
  const { date, time } = useFormat();
  const shown = visits.filter((visit) => (!filters.status || visit.visit_status === filters.status)
    && (!filters.staff || visit.lines.some((line) => line.staff_id === filters.staff)));
  const names = (values: string[]) => [...new Set(values)].join(', ');

  function range(change: { from?: string; to?: string }) {
    const next = { from, to, ...change };
    if (!next.from || !next.to) return;
    // The other end follows when the range would be upside down.
    if (next.from > next.to) Object.assign(next, change.from ? { to: next.from } : { from: next.to });
    onFilter({ ...filters, ...next });
  }

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-auto">
      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" aria-label={t('from')} value={from} onChange={(e) => range({ from: e.target.value })} className="w-40" />
        <Input type="date" aria-label={t('to')} value={to} onChange={(e) => range({ to: e.target.value })} className="w-40" />
        <Select aria-label={tc('status')} value={filters.status} onChange={(e) => onFilter({ ...filters, status: e.target.value as Filters['status'] })} className="w-44">
          <option value="">{t('allStatuses')}</option>
          {VISIT_STATUSES.map((status) => <option key={status} value={status}>{t(`status.${status}`)}</option>)}
        </Select>
        <Select aria-label={t('person')} value={filters.staff} onChange={(e) => onFilter({ ...filters, staff: e.target.value })} className="w-44">
          <option value="">{t('allStaff')}</option>
          {schedule.staff.filter((person) => person.does_services).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </Select>
      </div>
      <DataTable
        columns={[t('time'), t('client'), tn('services'), tn('staff'), tc('status')].map((label) => ({ label }))}
        loading={loading}
        empty={!shown.length}
        icon={CalendarDays}
        emptyText={t('empty')}
      >
        {shown.map((visit) => (
          <tr key={visit.id} aria-selected={visit.id === selected} onClick={() => onOpen(visit)} className="cursor-pointer">
            <td className="whitespace-nowrap tabular-nums">
              <span className="block font-semibold"><bdi>{time(visit.starts_at)}</bdi></span>
              <span className="block text-xs text-muted-foreground"><bdi>{date(visit.business_date)}</bdi></span>
            </td>
            <td>
              <button type="button" className="rounded text-start font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">{visit.customer_name}</button>
              <SeriesTag series={visit.series} className="ms-1.5 align-middle text-xs text-muted-foreground" />
              {visit.client_alert && (
                <span className="ms-1.5 inline-flex align-middle text-amber-700 dark:text-amber-300" title={tcl('hasAlert')}>
                  <TriangleAlert aria-hidden="true" className="size-4" /><span className="sr-only">{tcl('hasAlert')}</span>
                </span>
              )}
              {visit.needs_attention && <span className="block text-xs font-semibold text-destructive">{t('needsAttention')}</span>}
            </td>
            <td>{visit.lines.map((line) => line.name).join(', ')}</td>
            <td>{names(visit.lines.map((line) => line.staff_name ?? ts('needsPerson')))}</td>
            <td><Badge tone={STATUS_TONES[visit.visit_status]}>{t(stageKey(visit.visit_status, visit.stage))}</Badge></td>
          </tr>
        ))}
      </DataTable>
    </div>
  );
}
