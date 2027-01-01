/** The credit note or refund receipt (docs/design/money.md 4), printed from what the refund recorded. */
import { PACKAGE_METHOD, VOUCHER_METHOD } from '../../shared/prepaid-types';
import { getCountryByCode } from '../countries';
import { getAllSettings } from '../db';
import type { FullRefund } from '../services/refunds';
import { buildEscPos, type Line } from './escpos';
import { prepaidOnRefund, type PrepaidOnRefund } from './prepaid-lines';
import type { PrinterRow } from './profiles';
import type { ReceiptLabels } from './receipt-labels';
import { COMPOSITION_DECLARATION, createMoneyFormatter, createWriter, storeTime, type Rendered } from './receipt';
import { drawIfNeeded, optionsFor, type PrintJob } from './thermal';

const REASONS = {
  not_satisfied: 'reasonNotSatisfied', wrong_entry: 'reasonWrongEntry', product_returned: 'reasonProductReturned',
  double_charge: 'reasonDoubleCharge', other: 'reasonOther',
} as const satisfies Record<FullRefund['reason'], keyof ReceiptLabels>;

export function renderCreditNote({ refund, settings, latin, image, prepaid }: {
  refund: FullRefund; settings: Record<string, string>; latin: boolean; image?: boolean; prepaid?: PrepaidOnRefund;
}): Rendered {
  const { print, label, plain, result } = createWriter({ settings, latin, image });
  const format = createMoneyFormatter(settings, latin);
  const number = (amount: number) => plain(format.number(amount));
  const date = (value: string) => plain(storeTime(value, settings.timezone || 'UTC'));
  const { document } = refund;
  const { seller, client, original } = document;
  const lines: Line[] = [];
  const add = (text: string, right?: string, style: Partial<Line> = {}) => lines.push({ text, right, ...style });
  const rule = (kind: '-' | '=' = '-') => lines.push({ text: '', rule: kind });

  add(label(document.title === 'credit_note' ? 'creditNote' : 'refundReceipt'), undefined, { center: true, bold: true });
  if (document.composition) add(plain(COMPOSITION_DECLARATION), undefined, { center: true });
  if (seller.name) add(print(seller.name, 'business name', 'Receipt'), undefined, { center: true, bold: true, tall: true });
  for (const row of seller.address.split(/\r?\n/).filter((part) => part.trim())) add(print(row, 'address'), undefined, { center: true });
  if (seller.phone) add(`${label('phone')}: ${print(seller.phone, 'phone')}`, undefined, { center: true });
  if (seller.tax_id) {
    const own = getCountryByCode(settings.country)?.taxIdLabel;
    add(`${own ? print(own, 'tax ID label') : label('taxId')}: ${print(seller.tax_id, 'tax ID')}`, undefined, { center: true });
  }
  rule('=');
  add(`${label('number')}: ${print(refund.number, 'note number')}`);
  add(`${label('date')}: ${date(refund.at)}`);
  add(`${label('originalBill')}: ${print(original.number, 'bill number')}`);
  add(`${label('date')}: ${date(original.date)}`);
  if (client) {
    add(`${label('customer')}: ${print(client.name, 'customer name', 'Customer')}`);
    if (client.gstin) add(`GSTIN: ${print(client.gstin, 'customer GSTIN')}`);
  }
  add(`${label('reason')}: ${label(REASONS[refund.reason])}`);
  if (refund.note) add(`${label('note')}: ${print(refund.note, 'notes')}`);
  rule();
  add(label('item'), format.currency ? `${label('amount')} (${format.currency})` : label('amount'), { bold: true });
  rule();
  refund.lines.forEach((line, index) => {
    add(print(line.name, 'item names', `Item ${index + 1}`), number(line.amount));
    if (line.quantity) add(`  x ${plain(String(line.quantity))}`);
  });
  rule();

  const taxes: { title: string; rate: number; amount: number }[] = refund.tax_amount ? JSON.parse(refund.tax_breakdown || '[]') : [];
  add(label('taxableAll'), number(refund.subtotal));
  for (const tax of taxes) {
    add([print(tax.title, 'tax names', 'Tax'), tax.rate ? plain(`${tax.rate}%`) : ''].filter(Boolean).join(' '), number(tax.amount));
  }
  if (refund.round_off) add(label('roundOff'), number(refund.round_off));
  rule('=');
  add(label('total'), plain(format.money(refund.total)), { bold: true, tall: true });
  rule('=');

  const paid = refund.payments.filter((payment) => payment.amount);
  if (paid.length) add(label('moneyBack'), undefined, { bold: true });
  for (const { method, amount } of paid) {
    const known = (['cash', 'card', 'wallet'] as const).find((entry) => entry === method);
    const name = known ? label(known)
      : method === PACKAGE_METHOD ? label('dayPackage')
      : method === VOUCHER_METHOD ? label('giftVoucher')
      : print(method === 'upi' ? 'UPI' : method, 'payment method', 'Payment');
    add(name, number(-amount));
  }
  if (prepaid?.sessions) add(label('sessionsBack', { count: plain(String(prepaid.sessions)) }));
  for (const voucher of prepaid?.vouchers ?? []) {
    add(label('voucherLeft', { code: plain(`...${voucher.last4}`) }), plain(format.money(voucher.left)));
  }
  if (document.tip) add(label('tipReturned'), plain(format.money(document.tip)));
  return result(lines);
}

export async function buildCreditNoteJob(printer: PrinterRow, refund: FullRefund): Promise<PrintJob> {
  const options = optionsFor(printer);
  const settings = getAllSettings();
  const prepaid = prepaidOnRefund(refund.id);
  const compose = (image: boolean) => renderCreditNote({ refund, settings, latin: options.latin, image, prepaid });
  const { image, failed } = await drawIfNeeded(printer, settings, compose);
  const { lines, warnings } = compose(false);
  return {
    data: buildEscPos(image ? [] : lines, { ...options, copies: printer.copies }, image),
    warnings: image ? [] : warnings.length || !failed ? warnings : [failed],
  };
}
