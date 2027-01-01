'use client';

import { FileChartColumn } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { DataTable } from '@/components/ui/data-table';
import { useFormat } from '@/hooks/useFormat';
import { cn } from '@/lib/utils';
import type { Cell, ColumnType, Sheet } from './sheet';

/** A year of bills is too long to draw; the file has every row. */
const SHOWN = 200;
const isAmount = (type: ColumnType) => type === 'money' || type === 'number' || type === 'rate';

export function ReportTable({ title, report, totalLabel }: {
  title: string;
  /** Null while loading. */
  report: Sheet | null;
  totalLabel: string;
}) {
  const t = useTranslations('reports');
  const { money, number, date } = useFormat();

  function show(value: Cell, type: ColumnType) {
    if (value === null || value === '') return '—';
    if (type === 'money') return money(Number(value));
    if (type === 'number') return number(Number(value));
    if (type === 'rate') return <bdi>{number(Number(value))}%</bdi>;
    if (type === 'date') return <bdi>{date(value)}</bdi>;
    return type === 'code' ? <bdi>{value}</bdi> : value;
  }
  const cellClass = (type: ColumnType) => cn(
    isAmount(type) ? 'whitespace-nowrap text-end tabular-nums' : type === 'text' ? 'min-w-32' : 'whitespace-nowrap',
  );
  const totals = report?.columns.some((column) => column.total !== undefined);

  return (
    <>
      <DataTable
        label={title}
        loading={!report}
        empty={report?.rows.length === 0}
        icon={FileChartColumn}
        emptyText={t('empty')}
        columns={report?.columns.map((column) => ({ label: column.label, end: isAmount(column.type) })) ?? []}
        foot={totals && (
          <tr>
            {report!.columns.map((column, index) => (index === 0 ? (
              <th key={index} scope="row" className="text-start">{totalLabel}</th>
            ) : (
              <td key={index} className={cellClass(column.type)}>{column.total === undefined ? '' : show(column.total, column.type)}</td>
            )))}
          </tr>
        )}
      >
        {report?.rows.slice(0, SHOWN).map((row, index) => (
          <tr key={index}>
            {row.map((value, column) => (
              <td key={column} className={cellClass(report.columns[column].type)}>{show(value, report.columns[column].type)}</td>
            ))}
          </tr>
        ))}
      </DataTable>
      {!!report && report.rows.length > SHOWN && (
        <p className="text-sm text-muted-foreground">{t('shownRows', { shown: number(SHOWN), total: number(report.rows.length) })}</p>
      )}
    </>
  );
}
