/** The gift voucher and the balance slip (docs/design/repeat-visits.md 5), and the same words for WhatsApp. */
import type { PrepaidHolding, ShareAnswer } from '../../shared/prepaid-types';
import { getAllSettings, getDatabase } from '../db';
import { OrderInputError } from '../services/order-totals';
import { holding, holdingView } from '../services/prepaid';
import { buildEscPos, type Line } from './escpos';
import type { PrinterRow } from './profiles';
import { createMoneyFormatter, createWriter, storeTime, type Rendered } from './receipt';
import { drawIfNeeded, optionsFor, type PrintJob } from './thermal';

/** With the whole code of a voucher. Only what is paid for and still open has a slip. */
export function slipHolding(id: unknown): PrepaidHolding {
  const row = holding(id);
  if (row.status !== 'active') {
    throw new OrderInputError('This is not active', 409, { code: row.status === 'replaced' ? 'replaced' : 'not_active' });
  }
  return holdingView(row, true);
}

interface SlipInput {
  held: PrepaidHolding;
  /** A voucher printed again shows what is left and says it is a copy. */
  reprint?: boolean;
  settings: Record<string, string>;
  latin: boolean;
  image?: boolean;
  /** False for the WhatsApp text, which starts with the salon's name by itself. */
  paper?: boolean;
}

export function renderVoucher({ held, reprint, settings, latin, image, paper = true }: SlipInput): Rendered {
  const { print, label, plain, result } = createWriter({ settings, latin, image });
  const format = createMoneyFormatter(settings, latin);
  const money = (amount: number) => plain(format.money(amount));
  const voucher = held.kind === 'voucher';
  // A part-used voucher printed as new would promise too much.
  const again = voucher && (!!reprint || held.balance.amount < held.price);
  const lines: Line[] = [];
  const add = (text: string, style: Partial<Line> = {}) => lines.push({ text, center: true, ...style });
  const rule = () => lines.push({ text: '', rule: '=' });
  const name = (value: string) => print(value, 'customer name', 'Customer');

  if (paper) {
    if (again) add(label('copy'), { bold: true });
    if (settings.business_name) add(print(settings.business_name, 'business name', 'Salon'), { bold: true, tall: true });
    if (settings.business_phone) add(`${label('phone')}: ${print(settings.business_phone, 'phone')}`);
    rule();
  }

  if (voucher) {
    add(label('giftVoucher'), { bold: true });
    add(money(held.price), { bold: true, tall: true });
    add(plain(held.code!), { bold: true, tall: true });
    if (again) add(label('balanceLeft', { amount: money(held.balance.amount) }), { bold: true });
    const receiver = held.receiver_name || held.customer_name;
    if (receiver) add(label('voucherFor', { name: name(receiver) }));
    if (held.buyer_name) add(label('voucherFrom', { name: name(held.buyer_name) }));
  } else {
    add(label('balanceSlip'), { bold: true });
    add(print(held.name, 'item names', 'Package'), { bold: true, tall: true });
    if (held.customer_name) add(`${label('customer')}: ${name(held.customer_name)}`);
    for (const group of held.groups) {
      lines.push({
        text: group.service_names.map((service) => print(service, 'item names', 'Service')).join(', '),
        right: label('sessionsLeft', { left: plain(String(group.sessions_left)), total: plain(String(group.sessions_sold)) }),
      });
    }
    if (held.services_percent) add(label('offServices', { percent: plain(String(held.services_percent)) }));
    if (held.products_percent) add(label('offProducts', { percent: plain(String(held.products_percent)) }));
  }

  add(held.ends_on ? label('validTo', { date: plain(held.ends_on) }) : label('noEnd'));
  if (voucher) {
    const terms = (settings.voucher_terms || '').split(/\r?\n/).filter((row) => row.trim());
    for (const row of terms.length ? terms.map((text) => print(text, 'notes')) : [label('notCash')]) add(row);
  }
  if (paper) {
    rule();
    add(plain(storeTime(new Date().toISOString(), settings.timezone || 'UTC')));
  }
  return result(lines);
}

export async function buildVoucherJob(printer: PrinterRow, held: PrepaidHolding, reprint: boolean): Promise<PrintJob> {
  const options = optionsFor(printer);
  const settings = getAllSettings();
  const compose = (image: boolean) => renderVoucher({ held, reprint, settings, latin: options.latin, image });
  const { image, failed } = await drawIfNeeded(printer, settings, compose);
  const { lines, warnings } = compose(false);
  return {
    data: buildEscPos(image ? [] : lines, options, image),
    warnings: image ? [] : warnings.length || !failed ? warnings : [failed],
  };
}

/** The slip as a message, and whose number to send it to: the receiver's, else the buyer's or holder's. */
export function shareSlip(id: unknown): ShareAnswer {
  const held = slipHolding(id);
  // Composed as for an image, so that every letter is kept; the direction marks are for paper only.
  const { lines } = renderVoucher({ held, settings: getAllSettings(), latin: false, image: true, paper: false });
  const text = lines.map((line) => [line.text, line.right].filter(Boolean).join(': ')).join('\n').replace(/[\u2066-\u2069]/g, '');
  const phone = getDatabase().prepare('SELECT phone FROM customers WHERE id = ?');
  const found = [held.customer_id, held.buyer_customer_id]
    .map((client) => (client ? (phone.get(client) as { phone: string | null } | undefined)?.phone : null))
    .find(Boolean);
  return { text, phone: found ?? null, holding: held };
}
