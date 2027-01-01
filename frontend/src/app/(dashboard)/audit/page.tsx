'use client';

import { toCsv } from '@shared/csv';
import { Download, History, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { DateInput } from '@/components/ui/date-input';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { useDescribe, type Change, type LogEntry } from './describe';

interface Data {
  key: string;
  entries: LogEntry[];
  total: number;
  page: number;
  pages: number;
  people: { id: string; name: string | null }[];
  actions: string[];
}

const NO_FILTERS = { from: '', to: '', user: '', action: '', q: '' };

export default function ActivityLogPage() {
  const t = useTranslations('audit');
  const tn = useTranslations('nav');
  const tc = useTranslations('common');
  const td = useTranslations('dashboard');
  const tp = useTranslations('payments');
  const pager = useTranslations('calendar');
  const apiError = useApiError();
  const { money, number, dateTime } = useFormat();
  const { actionName, role, changes, reason } = useDescribe();
  const [filters, setFilters] = useState(NO_FILTERS);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);

  const set = (change: Partial<typeof NO_FILTERS>) => { setFilters((now) => ({ ...now, ...change })); setPage(1); };
  // The search waits for a pause in the typing.
  useEffect(() => {
    if (q === filters.q) return;
    const timer = setTimeout(() => set({ q }), 300);
    return () => clearTimeout(timer);
  }, [q, filters.q]);

  const wrongOrder = !!filters.from && !!filters.to && filters.to < filters.from;
  const params = Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
  const key = JSON.stringify({ ...params, page });

  useEffect(() => {
    if (wrongOrder) return;
    let current = true;
    setFailed(false);
    api.get('/audit', { params: JSON.parse(key) })
      .then((res) => { if (current) setData({ ...res.data, key }); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [key, wrongOrder, attempt]);

  const text = (change: Change) => `${change.label}: ${[change.before, change.after].filter((value) => value !== undefined).join(' → ')}`;

  async function download() {
    setSaving(true);
    try {
      const res = await api.get('/audit/export', { params });
      const side = (list: Change[], end: 'before' | 'after') =>
        list.filter((change) => change[end] !== undefined).map((change) => `${change.label}: ${change[end]}`).join('; ');
      const rows = (res.data.entries as LogEntry[]).map((entry) => {
        const list = changes(entry);
        return [
          dateTime(entry.at), entry.user_name, entry.role && role(entry.role), actionName(entry.action), entry.subject,
          entry.amount, reason(entry), entry.approver, side(list, 'before'), side(list, 'after'),
        ];
      });
      const heading = [t('time'), t('person'), t('role'), t('what'), t('record'), t('amount'), t('reason'), t('approver'), t('before'), t('after')];
      const url = URL.createObjectURL(new Blob([toCsv([heading, ...rows])], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `flosalon-activity-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    }
    setSaving(false);
  }

  const loading = !data || (data.key !== key && !wrongOrder);
  const filtering = Object.keys(params).length > 0;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader title={tn('audit')} note={t('note')}>
        <Button variant="outline" disabled={saving || wrongOrder || !data?.total} onClick={() => void download()}>
          <Download className="size-4" /> {t('download')}
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-start gap-3">
        <Field label={td('periodStart')} htmlFor="log_from">
          <DateInput id="log_from" value={filters.from} onChange={(e) => set({ from: e.target.value })} pickerLabel={td('openDatePicker')} />
        </Field>
        <Field label={td('periodEnd')} htmlFor="log_to">
          <DateInput id="log_to" value={filters.to} aria-invalid={wrongOrder} onChange={(e) => set({ to: e.target.value })} pickerLabel={td('openDatePicker')} />
          {wrongOrder && <p role="alert" className="mt-1 text-xs font-medium text-destructive">{t('dateOrder')}</p>}
        </Field>
        <Field label={t('person')} htmlFor="log_person" className="w-44">
          <Select id="log_person" value={filters.user} onChange={(e) => set({ user: e.target.value })}>
            <option value="">{t('everyone')}</option>
            {data?.people.map((person) => <option key={person.id} value={person.id}>{person.name ?? '—'}</option>)}
          </Select>
        </Field>
        <Field label={t('what')} htmlFor="log_action" className="w-60">
          <Select id="log_action" value={filters.action} onChange={(e) => set({ action: e.target.value })}>
            <option value="">{t('allActions')}</option>
            {data?.actions.map((action) => [action, actionName(action)])
              .sort(([, a], [, b]) => a.localeCompare(b))
              .map(([action, name]) => <option key={action} value={action}>{name}</option>)}
          </Select>
        </Field>
        <Field label={t('search')} htmlFor="log_search" className="min-w-52 flex-1">
          <Input id="log_search" type="search" value={q} onChange={(e) => setQ(e.target.value)} />
        </Field>
      </div>

      {failed && (
        <Notice>
          <p role="alert" className="me-auto">{tc('loadFailed')}</p>
          <Button variant="outline" size="sm" onClick={() => setAttempt(attempt + 1)}><RefreshCw className="size-4" /> {tp('retry')}</Button>
        </Notice>
      )}

      {!(failed && loading) && (
        <DataTable
          loading={loading}
          empty={data?.entries.length === 0}
          icon={History}
          emptyText={filtering ? tc('noResults') : t('empty')}
          columns={[{ label: t('time') }, { label: t('person') }, { label: t('what') }, { label: t('amount'), end: true }, { label: t('details') }]}
        >
          {data?.entries.map((entry) => (
            <tr key={entry.id} className="align-top">
              <td className="whitespace-nowrap"><bdi>{dateTime(entry.at)}</bdi></td>
              <td>
                {entry.user_name ?? '—'}
                {entry.role && <span className="block text-xs text-muted-foreground">{role(entry.role)}</span>}
              </td>
              <td className="min-w-48">
                <span className="font-medium">{actionName(entry.action)}</span>
                {entry.subject && <bdi className="block text-xs text-muted-foreground">{entry.subject}</bdi>}
              </td>
              <td className="whitespace-nowrap text-end tabular-nums">{entry.amount === null ? '' : money(entry.amount)}</td>
              <td className="min-w-56 break-words">
                {changes(entry).map((change) => <p key={change.key}><bdi>{text(change)}</bdi></p>)}
                {entry.reason && <p className="text-muted-foreground">{t('reason')}: <bdi>{reason(entry)}</bdi></p>}
                {entry.approver && <p className="text-muted-foreground">{t('approver')}: <bdi>{entry.approver}</bdi></p>}
              </td>
            </tr>
          ))}
        </DataTable>
      )}

      {data && data.total > 0 && (
        <nav aria-label={t('pages')} className="flex items-center justify-end gap-3 text-sm">
          <span className="me-auto text-muted-foreground" aria-live="polite">
            {t('pageOf', { page: number(data.page), pages: number(data.pages) })}
          </span>
          <Button variant="outline" size="sm" disabled={loading || data.page <= 1} onClick={() => setPage(data.page - 1)}>{pager('previous')}</Button>
          <Button variant="outline" size="sm" disabled={loading || data.page >= data.pages} onClick={() => setPage(data.page + 1)}>{pager('next')}</Button>
        </nav>
      )}
    </div>
  );
}
