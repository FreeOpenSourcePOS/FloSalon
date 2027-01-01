'use client';

/** Reports to read and download (docs/design/stock-reports-phones.md 2). The report and period are in the address. */
import type { LiveTopic } from '@shared/live';
import { Download, RefreshCw } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { isDate, PRESETS, rangeOf, type Preset, type Range } from '@/components/reports/period';
import { ReportTable } from '@/components/reports/ReportTable';
import { csvRows } from '@/components/reports/sheet';
import { reportUrl, REPORTS, useReports, type ReportId } from '@/components/reports/useReports';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';
import { Field } from '@/components/ui/field';
import { Notice } from '@/components/ui/notice';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import { getCurrencyFractionDigits } from '@/lib/countries';
import { downloadCsv } from '@/lib/download-csv';
import { useAuthStore } from '@/store/auth';

const TOPICS: LiveTopic[] = ['visits', 'tickets', 'staff'];
/** The most the server reads at once. */
const MAX_DAYS = 1096;

export default function ReportsPage() {
  // The desktop build is a static export, so the query is read under Suspense.
  return <Suspense fallback={<Skeleton className="h-64 rounded-2xl" />}><Reports /></Suspense>;
}

function Reports() {
  const t = useTranslations('reports');
  const tc = useTranslations('common');
  const td = useTranslations('dashboard');
  const tv = useTranslations('calendar');
  const ta = useTranslations('audit');
  const tp = useTranslations('payments');
  const { date } = useFormat();
  const currency = useAuthStore((state) => state.tenant?.currency || '');
  const { names, build, totalLabel, download } = useReports();
  const router = useRouter();
  const query = useSearchParams();

  const today = useLiveGet<{ today: string }>('/reports/today', TOPICS);
  const linked = query.get('report') as ReportId;
  const id = REPORTS.includes(linked) ? linked : 'sales';
  const [from, to] = [query.get('from'), query.get('to')];
  const range: Range | null = isDate(from) && isDate(to) ? { from, to }
    : today.data ? rangeOf('thisMonth', today.data.today) : null;

  const wrongOrder = !!range && range.to < range.from;
  const tooLong = !!range && (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 >= MAX_DAYS;
  const valid = !!range && !wrongOrder && !tooLong;
  const url = valid ? reportUrl(id, range) : null;
  const answer = useLiveGet<unknown>(url, TOPICS);
  const report = answer.data ? build(id, answer.data) : null;
  const failed = answer.failed || (today.failed && !today.data);

  // Several periods can be the same days (on a Monday, this week is today), so the one picked is remembered.
  const [picked, setPicked] = useState<Preset | 'own' | null>(null);
  const matches = (preset: Preset) => {
    if (!range || !today.data) return false;
    const days = rangeOf(preset, today.data.today);
    return days.from === range.from && days.to === range.to;
  };
  const period = picked === 'own' || (picked && matches(picked)) ? picked : PRESETS.find(matches) ?? 'own';

  // What the date fields hold, which while typing is not yet a date.
  const [draft, setDraft] = useState({ from: '', to: '' });
  useEffect(() => { setDraft({ from: range?.from ?? '', to: range?.to ?? '' }); }, [range?.from, range?.to]);

  const go = (report: ReportId, days: Range | null) => {
    const params = new URLSearchParams({ report, ...days });
    router.replace(`/reports?${params}`, { scroll: false });
  };
  const choosePeriod = (value: Preset | 'own') => {
    setPicked(value);
    if (value !== 'own' && today.data) go(id, rangeOf(value, today.data.today));
    // Own dates start from the ones shown, and stay in the address.
    else if (range) go(id, range);
  };
  const setDate = (end: keyof Range, value: string) => {
    setDraft((now) => ({ ...now, [end]: value }));
    if (range && isDate(value)) go(id, { ...range, [end]: value });
  };

  const presetNames: Record<Preset | 'own', string> = {
    today: tv('today'), yesterday: t('yesterday'), thisWeek: t('thisWeek'), thisMonth: t('thisMonth'),
    lastMonth: t('lastMonth'), own: t('ownDates'),
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader
        title={t('title')}
        note={valid && <bdi>{range.from === range.to ? date(range.from) : `${date(range.from)} – ${date(range.to)}`}</bdi>}
      >
        <Button
          variant="outline"
          disabled={!report?.rows.length}
          onClick={() => downloadCsv(
            `flosalon-${id}-${range!.from}-to-${range!.to}.csv`,
            csvRows(report!, currency, getCurrencyFractionDigits(currency)),
          )}
        >
          <Download className="size-4" /> {download}
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-start gap-3">
        <Field label={t('report')} htmlFor="report_name" className="w-64 max-w-full">
          <Select id="report_name" value={id} onChange={(e) => go(e.target.value as ReportId, range)}>
            {REPORTS.map((report) => <option key={report} value={report}>{names[report]}</option>)}
          </Select>
        </Field>
        <Field label={t('period')} htmlFor="report_period" className="w-48 max-w-full">
          <Select id="report_period" value={period} disabled={!today.data} onChange={(e) => choosePeriod(e.target.value as Preset | 'own')}>
            {[...PRESETS, 'own' as const].map((preset) => <option key={preset} value={preset}>{presetNames[preset]}</option>)}
          </Select>
        </Field>
        {period === 'own' && !!range && (
          <>
            <Field label={td('periodStart')} htmlFor="report_from">
              <DateInput id="report_from" value={draft.from} onChange={(e) => setDate('from', e.target.value)} pickerLabel={td('openDatePicker')} />
            </Field>
            <Field label={td('periodEnd')} htmlFor="report_to">
              <DateInput id="report_to" value={draft.to} aria-invalid={wrongOrder || tooLong} onChange={(e) => setDate('to', e.target.value)} pickerLabel={td('openDatePicker')} />
            </Field>
          </>
        )}
      </div>

      {(wrongOrder || tooLong) && (
        <p role="alert" className="text-sm font-medium text-destructive">{wrongOrder ? ta('dateOrder') : t('tooLong')}</p>
      )}

      {failed && (
        <Notice>
          <p role="alert" className="me-auto">{tc('loadFailed')}</p>
          <Button variant="outline" size="sm" onClick={() => { void today.reload(); void answer.reload(); }}>
            <RefreshCw className="size-4" /> {tp('retry')}
          </Button>
        </Notice>
      )}

      {!wrongOrder && !tooLong && !(failed && !report) && (
        <ReportTable title={names[id]} report={report} totalLabel={totalLabel} />
      )}
    </div>
  );
}
