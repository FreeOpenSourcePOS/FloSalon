/** The reports: where each one comes from, its columns, its rows and its totals. */
import type { PrepaidReport } from '@shared/prepaid-types';
import type { AppointmentsReport, ItemsReport, RegisterReport, TaxReport } from '@shared/report-types';
import { useTranslations } from 'use-intl';
import { useMethodName } from '@/components/tickets/useMethodName';
import { useFormat } from '@/hooks/useFormat';
import { sheet, type Sheet } from './sheet';
import type { Range } from './period';

export const REPORTS = ['sales', 'payments', 'items', 'staff', 'bills', 'tax', 'appointments', 'prepaid'] as const;
export type ReportId = (typeof REPORTS)[number];

interface SalesAnswer {
  dailySales: { date: string; orders: number; collected: number; refunded: number; sales: number }[];
  byPaymentMethod: { method: string; count: number; total: number }[];
}
interface StaffAnswer { performance: { name: string; services_performed: number; total_sales: number }[] }

export function reportUrl(id: ReportId, { from, to }: Range): string {
  const named = `start_date=${from}&end_date=${to}`;
  const short = `from=${from}&to=${to}`;
  if (id === 'sales' || id === 'payments') return `/reports/sales?${named}`;
  if (id === 'staff') return `/reports/staff-performance?${named}`;
  return `/reports/${id === 'bills' ? 'register' : id}?${short}`;
}

export function useReports() {
  const t = useTranslations('reports');
  const tn = useTranslations('nav');
  const tc = useTranslations('common');
  const td = useTranslations('dashboard');
  const tr = useTranslations('receipt');
  const tb = useTranslations('bill');
  const tp = useTranslations('products');
  const tv = useTranslations('calendar');
  const tcash = useTranslations('cash');
  const tpay = useTranslations('pay');
  const ta = useTranslations('audit');
  const to = useTranslations('orders');
  const tax = useTranslations('tax');
  const tpre = useTranslations('prepaid');
  const tbo = useTranslations('board');
  const methodName = useMethodName();
  const { roundMoney } = useFormat();

  const names: Record<ReportId, string> = {
    sales: t('salesByDay'), payments: t('payments'), items: tp('title'), staff: t('workByPerson'),
    bills: td('register'), tax: tr('tax'), appointments: tn('appointments'), prepaid: tn('prepaid'),
  };

  /** `data` is the answer of `reportUrl(id)`. */
  function build(id: ReportId, data: unknown): Sheet {
    if (id === 'sales') {
      const days = (data as SalesAnswer).dailySales;
      const none = days.every((day) => !day.orders && !day.collected && !day.refunded);
      return sheet(none ? [] : days, [
        { label: td('day'), type: 'date', value: (day) => day.date },
        { label: t('bills'), type: 'number', value: (day) => day.orders, total: 'sum' },
        { label: t('collected'), type: 'money', value: (day) => day.collected, total: 'sum' },
        { label: to('refunded'), type: 'money', value: (day) => day.refunded, total: 'sum' },
        { label: t('net'), type: 'money', value: (day) => day.sales, total: 'sum' },
      ], roundMoney);
    }
    if (id === 'payments') {
      return sheet((data as SalesAnswer).byPaymentMethod, [
        { label: tcash('method'), value: (row) => methodName(row.method) },
        { label: t('payments'), type: 'number', value: (row) => row.count, total: 'sum' },
        { label: tcash('amount'), type: 'money', value: (row) => row.total, total: 'sum' },
      ], roundMoney);
    }
    if (id === 'items') {
      return sheet((data as ItemsReport).items, [
        { label: tc('name'), value: (item) => item.name },
        { label: tpay('kind'), value: (item) => (item.kind === 'retail' ? tc('retail') : item.kind ? tc('service') : '—') },
        { label: tbo('quantity'), type: 'number', value: (item) => item.quantity, total: 'sum' },
        { label: t('netSales'), type: 'money', value: (item) => item.sales, total: 'sum' },
      ], roundMoney);
    }
    if (id === 'staff') {
      const people = (data as StaffAnswer).performance.filter((person) => person.services_performed || person.total_sales);
      return sheet(people, [
        { label: tn('staff'), value: (person) => person.name },
        // No total: a service done by two people counts for both.
        { label: tn('services'), type: 'number', value: (person) => person.services_performed },
        { label: td('sales'), type: 'money', value: (person) => person.total_sales, total: 'sum' },
      ], roundMoney);
    }
    if (id === 'bills') {
      const { rows, totals } = data as RegisterReport;
      type Row = RegisterReport['rows'][number];
      const kinds = { bill: tpay('bill'), credit_note: tr('creditNote'), refund_receipt: tr('refundReceipt') };
      return sheet<Row>(rows, [
        { label: tr('date'), type: 'date', value: (row) => row.date },
        { label: tr('number'), type: 'code', value: (row) => row.number },
        { label: tpay('kind'), value: (row) => kinds[row.kind] },
        { label: tr('originalBill'), type: 'code', value: (row) => row.original_number },
        { label: tv('client'), value: (row) => row.client_name },
        ...(rows.some((row) => row.gstin) ? [{ label: 'GSTIN', type: 'code' as const, value: (row: Row) => row.gstin }] : []),
        { label: tr('taxableAll'), type: 'money', value: (row) => row.taxable, total: totals.taxable },
        ...(totals.advance === undefined ? [] : [{
          label: tr('dayAdvance'), type: 'money' as const, value: (row: Row) => row.advance ?? 0, total: totals.advance,
        }]),
        { label: tr('tax'), type: 'money', value: (row) => (row.tax_reduced ? row.tax : 0), total: totals.tax },
        // Apart, as in the register's own totals, so that both tax columns add up to them.
        ...(rows.some((row) => !row.tax_reduced && row.tax) ? [{
          label: td('taxKept'), type: 'money' as const, value: (row: Row) => (row.tax_reduced ? 0 : row.tax), total: totals.tax_not_reduced,
        }] : []),
        { label: tb('roundOff'), type: 'money', value: (row) => row.round_off, total: totals.round_off },
        { label: tb('total'), type: 'money', value: (row) => row.total, total: totals.total },
      ], roundMoney);
    }
    if (id === 'tax') {
      const { rows, totals } = data as TaxReport;
      return sheet(rows, [
        { label: tax('taxName'), value: (row) => row.title },
        { label: t('rate'), type: 'rate', value: (row) => row.rate },
        // No total: two taxes on one service share its value.
        { label: tr('taxableAll'), type: 'money', value: (row) => row.taxable },
        { label: t('taxOnBills'), type: 'money', value: (row) => row.tax, total: totals.tax },
        { label: t('taxRefunded'), type: 'money', value: (row) => row.refunded, total: totals.refunded },
        { label: t('netTax'), type: 'money', value: (row) => row.net, total: totals.net },
      ], roundMoney);
    }
    if (id === 'appointments') {
      const { rows, totals } = data as AppointmentsReport;
      return sheet(rows, [
        { label: tn('staff'), value: (row) => (row.staff_id ? row.name ?? '—' : t('noStaff')) },
        ...(['booked', 'done', 'cancelled', 'no_show'] as const).map((key) => ({
          label: tv(`status.${key}`), type: 'number' as const, value: (row: AppointmentsReport['rows'][number]) => row[key], total: totals[key],
        })),
      ], roundMoney);
    }
    const days = (data as PrepaidReport).days;
    const none = days.every((day) => !day.received && !day.paid_in_advance && !day.used && !day.earned);
    return sheet(none ? [] : days, [
      { label: td('day'), type: 'date', value: (day) => day.date },
      { label: tpre('received'), type: 'money', value: (day) => day.received, total: 'sum' },
      { label: tr('dayAdvance'), type: 'money', value: (day) => day.paid_in_advance, total: 'sum' },
      { label: tpre('entryUsed'), type: 'money', value: (day) => day.used, total: 'sum' },
      { label: tr('dayEarned'), type: 'money', value: (day) => day.earned, total: 'sum' },
    ], roundMoney);
  }

  return { names, build, totalLabel: tb('total'), download: ta('download') };
}
