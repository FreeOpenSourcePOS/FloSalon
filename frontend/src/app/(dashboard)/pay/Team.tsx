'use client';

import type { PayReport, PayRow } from '@shared/pay';
import { HandCoins } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import { PayDetails } from '@/components/pay/PayDetails';
import { PayoutForm } from '@/components/pay/PayoutForm';
import { Person } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';

export function Team({ from, to }: { from: string; to: string }) {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { money, number } = useFormat();
  const canManage = useCan('pay.manage');
  const [report, setReport] = useState<PayReport | null>(null);
  const [details, setDetails] = useState<PayRow | null>(null);
  const [paying, setPaying] = useState<PayRow | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<PayReport>('/pay', { params: { from, to } });
      setReport(data);
    } catch (err) {
      setReport((current) => current ?? { from, to, rows: [], nobody: { count: 0, amount: 0 } });
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [from, to, apiError, tc]);
  useEffect(() => { void load(); }, [load]);
  useLive(['tickets', 'cash'], () => void load());

  const amounts = ['services_base', 'product_base', 'commission', 'tips', 'adjustments', 'due'] as const;
  const labels = { services_base: 'servicesSold', product_base: 'productsSold', commission: 'commission', tips: 'tips', adjustments: 'adjustments', due: 'due' } as const;

  return (
    <>
      {!!report?.nobody.count && (
        <Notice role="status">{t('nobodyEarns', { count: number(report.nobody.count), amount: money(report.nobody.amount) })}</Notice>
      )}
      <DataTable
        loading={!report}
        empty={report?.rows.length === 0}
        icon={HandCoins}
        emptyText={t('nothing')}
        columns={[{ label: t('person') }, ...amounts.map((key) => ({ label: t(labels[key]), end: true })), { label: '' }]}
      >
        {report?.rows.map((row) => (
          <tr key={row.staff_id}>
            <td>
              <button type="button" className="rounded text-start hover:underline" aria-label={`${t('details')}: ${row.name}`} onClick={() => setDetails(row)}>
                <Person name={row.name} />
              </button>
            </td>
            {amounts.map((key) => (
              <td key={key} className={`whitespace-nowrap text-end tabular-nums ${key === 'due' ? 'font-semibold' : ''}`}><bdi>{money(row[key])}</bdi></td>
            ))}
            <td className="whitespace-nowrap text-end">
              {/* In a narrower window the name opens the same. */}
              <Button variant="ghost" size="sm" className="hidden xl:inline-flex" aria-label={`${t('details')}: ${row.name}`} onClick={() => setDetails(row)}>{t('details')}</Button>
              {canManage && row.due > 0 && (
                <Button variant="outline" size="sm" aria-label={`${t('markPaid')}: ${row.name}`} onClick={() => setPaying(row)}>{t('markPaid')}</Button>
              )}
            </td>
          </tr>
        ))}
      </DataTable>
      <Modal open={!!details} onClose={() => { setDetails(null); void load(); }} title={details?.name ?? ''} className="max-w-4xl">
        {details && <PayDetails key={details.staff_id} path={`/pay/${details.staff_id}`} staffId={details.staff_id} from={from} to={to} />}
      </Modal>
      <Modal open={!!paying} onClose={() => setPaying(null)} title={paying?.name ?? ''} className="max-w-md">
        {paying && <PayoutForm key={paying.staff_id} staffId={paying.staff_id} from={from} to={to} onSaved={() => { setPaying(null); void load(); }} />}
      </Modal>
    </>
  );
}
