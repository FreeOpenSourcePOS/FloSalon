'use client';

import type { DayEntry, DayReport } from '@shared/cash-day';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { Button } from '@/components/ui/button';

export function useMethodName() {
  const t = useTranslations('payment');
  const tp = useTranslations('payments');
  const tr = useTranslations('receipt');
  return (method: string) => {
    if (method === 'cash' || method === 'card' || method === 'wallet') return t(method);
    if (method === 'prepaid_voucher') return tr('dayVoucher');
    if (method === 'prepaid_package') return tr('dayPackage');
    if (method === 'upi') return 'UPI';
    return method === 'other' || method === 'unknown' ? tp('other') : method;
  };
}

/** The report's words are the ones the receipt printer uses. */
export function useCategoryName() {
  const t = useTranslations('receipt');
  return (key: DayEntry['category_key'], name: string | null) => (key ? t(`day_${key}`) : name ?? '');
}

function Row({ label, children, strong }: { label: ReactNode; children: ReactNode; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 py-1 ${strong ? 'font-semibold' : ''}`}>
      <dt className="min-w-0">{label}</dt>
      <dd className="text-end tabular-nums"><bdi>{children}</bdi></dd>
    </div>
  );
}

/** Points, vouchers and packages are not money, so there is nothing to count. */
export const isUncounted = (method: string) => method === 'wallet' || method === 'prepaid_voucher' || method === 'prepaid_package';

export function Summary({ report }: { report: DayReport }) {
  const t = useTranslations('receipt');
  const tpre = useTranslations('prepaid');
  const { money, number } = useFormat();
  return (
    <>
      <dl>
        <Row label={t('dayFloat')}>{money(report.opening_float)}</Row>
        <Row label={t('dayBills')}>{number(report.bills)}</Row>
        <Row label={t('dayGross')}>{money(report.gross)}</Row>
        <Row label={t('discount')}>{money(report.discounts)}</Row>
        <Row label={t('tax')}>{money(report.tax)}</Row>
        <Row label={t('dayRefunds')}>{money(report.refunds)}</Row>
        <Row label={t('dayNet')} strong>{money(report.net)}</Row>
      </dl>
      {report.advance && (
        <dl className="mt-3">
          {([
            ['dayAdvance', 'advanceHint', report.advance.paid_in_advance],
            ['dayUsed', 'usedHint', report.advance.used],
            ['dayEarned', 'earnedHint', report.advance.earned],
          ] as const).map(([label, hint, amount]) => (
            <Row
              key={label} strong={label === 'dayEarned'}
              label={<>{t(label)}<span className="block text-xs font-normal opacity-70">{tpre(hint)}</span></>}
            >
              {money(amount)}
            </Row>
          ))}
        </dl>
      )}
      {report.tips.length > 0 && (
        <>
          <h3 className="mt-3 font-semibold">{t('dayTips')}</h3>
          <dl>{report.tips.map((tip, index) => <Row key={index} label={tip.name ?? t('dayTipsOpen')}>{money(tip.amount)}</Row>)}</dl>
        </>
      )}
    </>
  );
}

export function Entries({ entries, onVoid }: { entries: DayEntry[]; onVoid?: (entry: DayEntry) => void }) {
  const t = useTranslations('receipt');
  const tc = useTranslations('cash');
  const { money, time } = useFormat();
  const methodName = useMethodName();
  const categoryName = useCategoryName();
  const kinds = { in: t('dayIn'), out: t('dayOut'), expense: t('dayExpense'), payout: t('dayPayout') };
  return (
    <ul className="divide-y divide-current/10">
      {entries.map((entry) => {
        const title = [kinds[entry.kind], categoryName(entry.category_key, entry.category_name), entry.method !== 'cash' && methodName(entry.method)]
          .filter(Boolean).join(' · ');
        return (
          <li key={entry.id} className="break-inside-avoid py-2">
            <div className="flex items-start gap-3">
              <div className={`min-w-0 flex-1 ${entry.voided ? 'opacity-60' : ''}`}>
                <p className="font-medium">{title}</p>
                <p className="break-words text-xs opacity-70"><bdi>{time(entry.at)}</bdi> · {entry.by}{entry.note && ` · ${entry.note}`}</p>
                {entry.voided && <p className="text-xs">{t('dayVoided')}: {entry.void_reason}</p>}
              </div>
              <span className={`tabular-nums ${entry.voided ? 'line-through opacity-60' : ''}`}><bdi>{money(entry.amount)}</bdi></span>
              {onVoid && !entry.voided && entry.kind !== 'payout' && (
                <Button variant="ghost" size="sm" aria-label={`${tc('void')}: ${title} ${money(entry.amount)}`} onClick={() => onVoid(entry)}>{tc('void')}</Button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** A closed day as it was stored. */
export function ReportBody({ report }: { report: DayReport }) {
  const t = useTranslations('receipt');
  const tc = useTranslations('cash');
  const { money, date, dateTime } = useFormat();
  const methodName = useMethodName();
  return (
    <div className="space-y-4 text-sm">
      <div>
        <p className="font-semibold">{report.salon} · <bdi>{date(report.business_date)}</bdi></p>
        <p>{t('dayNumber', { number: String(report.number) })} · {t('dayRevision', { number: String(report.revision) })}</p>
        <p>{t('dayOpened')}: <bdi>{dateTime(report.opened_at)}</bdi> · {report.opened_by}</p>
        <p>{t('dayClosed')}: <bdi>{dateTime(report.closed_at)}</bdi> · {report.closed_by}</p>
      </div>
      <Summary report={report} />
      <div className="overflow-x-auto">
        <table className="w-full [&_td]:py-1 [&_td]:pe-3 [&_th]:py-1 [&_th]:pe-3 [&_th]:font-medium">
          <thead>
            <tr className="text-xs opacity-70">
              <th className="text-start">{tc('method')}</th>
              <th className="text-end">{t('dayExpected')}</th>
              <th className="text-end">{t('dayCounted')}</th>
              <th className="text-end">{t('dayDifference')}</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {report.methods.map((row) => (
              <tr key={row.method} className="border-t border-current/10">
                <th scope="row" className="text-start">{methodName(row.method)}</th>
                <td className="text-end"><bdi>{money(row.expected)}</bdi></td>
                <td className="text-end"><bdi>{row.counted !== null ? money(row.counted) : isUncounted(row.method) ? '—' : t('dayNotChecked')}</bdi></td>
                <td className="text-end"><bdi>{row.difference !== null ? money(row.difference) : '—'}</bdi></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {report.difference_reason && <p>{t('dayReason')}: {report.difference_reason}</p>}
      <dl>
        <Row label={t('dayLeft')}>{money(report.left_in_drawer ?? 0)}</Row>
        <Row label={t('dayRemove')} strong>{money(report.to_remove ?? 0)}</Row>
      </dl>
      {report.entries.length > 0 && <Entries entries={report.entries} />}
    </div>
  );
}
