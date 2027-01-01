/** The service slip (docs/design/scheduler.md 5.3): what to do for whom. Never a price or a phone number. */
import type { ClientAlert } from '../../shared/client-types';
import { getAllSettings } from '../db';
import { buildEscPos, type Line } from './escpos';
import type { PrinterRow } from './profiles';
import { createWriter, storeTime, type Rendered } from './receipt';
import { drawIfNeeded, optionsFor, type PrintJob } from './thermal';

export interface SlipVisit {
  token: number | null;
  customer_name: string;
  notes: string | null;
  order_number?: string | null;
  /** Kept only with the client's consent. */
  client_alert?: ClientAlert | null;
  lines: { name: string; staff_name: string | null; resource_name: string | null }[];
}

export function renderSlip({ visit, copy, settings, latin, image }: {
  visit: SlipVisit; copy: boolean; settings: Record<string, string>; latin: boolean; image?: boolean;
}): Rendered {
  const { print, label, plain, result } = createWriter({ settings, latin, image });
  const time = plain(storeTime(new Date().toISOString(), settings.timezone || 'UTC').slice(11));
  const lines: Line[] = [];
  if (copy) lines.push({ text: label('copy'), center: true, bold: true });
  lines.push(visit.token
    ? { text: label('token', { number: plain(String(visit.token)) }), right: time, bold: true, tall: true }
    : { text: time });
  lines.push({ text: print(visit.customer_name, 'customer name', 'Customer'), bold: true });
  const allergies = visit.client_alert?.allergies;
  if (allergies) lines.push({ text: label('allergy', { text: print(allergies, 'allergies') }), bold: true });
  visit.lines.forEach((line, index) => {
    const who = [
      line.staff_name && print(line.staff_name, 'staff names'),
      line.resource_name && print(line.resource_name, 'room names'),
    ].filter(Boolean).join('  ');
    lines.push({ text: `${index + 1}. ${print(line.name, 'item names', `Item ${index + 1}`)}`, right: who || undefined });
  });
  if (visit.notes) lines.push({ text: `${label('note')}: ${print(visit.notes, 'notes')}` });
  if (visit.order_number) lines.push({ text: label('ticket', { number: print(visit.order_number, 'ticket number') }) });
  return result(lines);
}

export async function buildSlipJob(printer: PrinterRow, visit: SlipVisit, copy: boolean): Promise<PrintJob> {
  const options = optionsFor(printer);
  const settings = getAllSettings();
  const compose = (image: boolean) => renderSlip({ visit, copy, settings, latin: options.latin, image });
  const { image, failed } = await drawIfNeeded(printer, settings, compose);
  const { lines, warnings } = compose(false);
  return {
    data: buildEscPos(image ? [] : lines, options, image),
    warnings: image ? [] : warnings.length || !failed ? warnings : [failed],
  };
}
