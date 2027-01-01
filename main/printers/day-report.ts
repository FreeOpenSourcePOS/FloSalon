/** The day report on the receipt printer (docs/design/money.md 3). */
import type { DayReport, PaymentChange } from '../../shared/cash-day';
import { PACKAGE_METHOD, VOUCHER_METHOD } from '../../shared/prepaid-types';
import { getAllSettings } from '../db';
import { buildEscPos, type Line } from './escpos';
import type { PrinterRow } from './profiles';
import { createMoneyFormatter, createWriter, storeTime, type Rendered } from './receipt';
import { drawIfNeeded, optionsFor, type PrintJob } from './thermal';

const ENTRY_LABELS = { in: 'dayIn', out: 'dayOut', expense: 'dayExpense', payout: 'dayPayout' } as const;

export function renderDayReport({ report, changes, settings, latin, image }: {
  report: DayReport; changes: PaymentChange[]; settings: Record<string, string>; latin: boolean; image?: boolean;
}): Rendered {
  const { print, label, plain, result } = createWriter({ settings, latin, image });
  const format = createMoneyFormatter(settings, latin);
  const number = (amount: number) => plain(format.number(amount));
  const time = (value: string) => plain(storeTime(value, settings.timezone || 'UTC'));
  const lines: Line[] = [];
  const add = (text: string, right?: string, style: Partial<Line> = {}) => lines.push({ text, right, ...style });
  const rule = () => lines.push({ text: '', rule: '-' });
  const method = (name: string) => (name === 'cash' || name === 'card' || name === 'wallet'
    ? label(name)
    : name === VOUCHER_METHOD ? label('dayVoucher') : name === PACKAGE_METHOD ? label('dayPackage')
    : print(name === 'upi' ? 'UPI' : name.charAt(0).toUpperCase() + name.slice(1), 'payment method', 'Payment'));

  add(print(report.salon, 'business name', 'Report'), undefined, { center: true, bold: true, tall: true });
  add(label('dayReport'), undefined, { center: true, bold: true });
  add(label('dayNumber', { number: plain(String(report.number)) }), undefined, { center: true });
  add(plain(report.business_date), undefined, { center: true });
  if (report.revision > 1) add(label('dayRevision', { number: plain(String(report.revision)) }), undefined, { center: true });
  rule();
  add(`${label('dayOpened')}: ${time(report.opened_at)}`);
  add(`  ${print(report.opened_by, 'staff names')}`);
  if (report.closed_at) {
    add(`${label('dayClosed')}: ${time(report.closed_at)}`);
    add(`  ${print(report.closed_by, 'staff names')}`);
  }
  add(label('dayFloat'), number(report.opening_float));
  rule();
  add(label('dayBills'), plain(String(report.bills)));
  add(label('dayGross'), number(report.gross));
  add(label('discount'), number(report.discounts));
  add(label('tax'), number(report.tax));
  add(label('dayRefunds'), number(report.refunds));
  add(label('dayNet'), number(report.net), { bold: true });
  if (report.tips.length) {
    rule();
    add(label('dayTips'), undefined, { bold: true });
    for (const tip of report.tips) add(tip.name ? print(tip.name, 'staff names') : label('dayTipsOpen'), number(tip.amount));
  }
  rule();
  for (const row of report.methods) {
    add(method(row.method), undefined, { bold: true });
    add(`  ${label('dayExpected')}`, number(row.expected));
    if (['wallet', VOUCHER_METHOD, PACKAGE_METHOD].includes(row.method)) continue;
    add(`  ${label('dayCounted')}`, row.counted === null ? label('dayNotChecked') : number(row.counted));
    if (row.difference !== null) add(`  ${label('dayDifference')}`, number(row.difference));
  }
  if (report.difference_reason) add(`${label('dayReason')}: ${print(report.difference_reason, 'notes')}`);
  if (report.advance) {
    rule();
    add(label('dayAdvance'), number(report.advance.paid_in_advance));
    add(label('dayUsed'), number(report.advance.used));
    add(label('dayEarned'), number(report.advance.earned), { bold: true });
  }
  if (report.left_in_drawer !== null) {
    rule();
    add(label('dayLeft'), number(report.left_in_drawer));
    add(label('dayRemove'), number(report.to_remove!), { bold: true });
  }
  if (report.entries.length) {
    rule();
    for (const entry of report.entries) {
      const category = entry.category_key
        ? label(`day_${entry.category_key}`)
        : entry.category_name && print(entry.category_name, 'category names');
      add([label(ENTRY_LABELS[entry.kind]), category, entry.method !== 'cash' && method(entry.method)].filter(Boolean).join(', '), number(entry.amount));
      if (entry.note) add(`  ${print(entry.note, 'notes')}`);
      if (entry.voided) add(`  ${label('dayVoided')}: ${print(entry.void_reason, 'notes')}`);
    }
  }
  if (changes.length) {
    rule();
    add(label('dayChanged'), undefined, { bold: true });
    for (const change of changes) add(method(change.method), number(change.amount));
  }
  return result(lines);
}

export async function buildDayReportJob(printer: PrinterRow, report: DayReport, changes: PaymentChange[]): Promise<PrintJob> {
  const options = optionsFor(printer);
  const settings = getAllSettings();
  const compose = (image: boolean) => renderDayReport({ report, changes, settings, latin: options.latin, image });
  const { image, failed } = await drawIfNeeded(printer, settings, compose);
  const { lines, warnings } = compose(false);
  return {
    data: buildEscPos(image ? [] : lines, options, image),
    warnings: image ? [] : warnings.length || !failed ? warnings : [failed],
  };
}
