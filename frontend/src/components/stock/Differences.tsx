'use client';

import type { CountLine } from '@shared/stock-types';
import { ClipboardCheck } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { DataTable } from '@/components/ui/data-table';
import { useFormat } from '@/hooks/useFormat';

/** The counted products that differ from what was expected, and what that is worth at cost. */
export function Differences({ lines, value }: { lines: CountLine[]; value: number }) {
  const t = useTranslations('stock');
  const tre = useTranslations('receipt');
  const { money, number } = useFormat();
  const rows = lines.filter((line) => line.difference);

  return (
    <DataTable
      loading={false}
      empty={!rows.length}
      icon={ClipboardCheck}
      emptyText={t('noDifference')}
      columns={[
        { label: t('product') }, { label: tre('dayExpected'), end: true }, { label: tre('dayCounted'), end: true },
        { label: tre('dayDifference'), end: true }, { label: t('value'), end: true },
      ]}
      foot={(
        <tr>
          <th scope="row" colSpan={4} className="text-start">{t('differenceValue')}</th>
          <td className="whitespace-nowrap text-end tabular-nums">{money(value)}</td>
        </tr>
      )}
    >
      {rows.map((line) => (
        <tr key={line.product_id}>
          <td className="min-w-32 font-medium">{line.product_name}</td>
          <td className="text-end tabular-nums">{number(line.expected!)}</td>
          <td className="text-end tabular-nums">{number(line.counted!)}</td>
          <td className="text-end font-semibold tabular-nums"><bdi dir="ltr">{line.difference! > 0 ? '+' : ''}{number(line.difference!)}</bdi></td>
          <td className="whitespace-nowrap text-end tabular-nums">{money(line.value!)}</td>
        </tr>
      ))}
    </DataTable>
  );
}
