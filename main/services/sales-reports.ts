/** The reports that only the Reports screen asks for (docs/design/stock-reports-phones.md 2). */
import type { AppointmentCounts, AppointmentsReport, ItemsReport, TaxReport } from '../../shared/report-types';
import { getDatabase } from '../db';
import { lineMoney } from './line-money';
import { buildSalesDataset, minorUnits, registerRows, UNNAMED_TAX, type SalesWindowContext } from './sales-dataset';
import { PEOPLE } from './staff';

export function itemsReport(from: string, to: string, ctx: SalesWindowContext): ItemsReport {
  const kind = getDatabase().prepare('SELECT kind FROM products WHERE id = ?');
  return {
    items: buildSalesDataset(from, to, ctx).items
      .map((item) => ({
        name: item.product_name,
        kind: (kind.get(item.product_id) as { kind: 'service' | 'retail' } | undefined)?.kind ?? null,
        quantity: item.quantity,
        sales: item.net_item_sales,
      }))
      .sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name)),
  };
}

const partKey = (part: { title: string; rate: number }) => `${part.title}|${part.rate}`;

/** The names of the taxes on a line, as stored with it. */
function lineTaxes(json: string | null): string[] {
  try {
    const parts = JSON.parse(json || '[]');
    return Array.isArray(parts) ? [...new Set(parts.map((part) => partKey({ title: String(part.title), rate: Number(part.rate) || 0 })))] : [];
  } catch {
    return [];
  }
}

/**
 * Tax by name and rate, from the register's own rows. A credit note that came too late to lower tax is left out,
 * as the register leaves it out of its tax.
 */
export function taxReport(from: string, to: string, ctx: SalesWindowContext): TaxReport {
  const db = getDatabase();
  const { units, money } = minorUnits(ctx);
  const items = db.prepare('SELECT id, tax_breakdown FROM order_items WHERE order_id = ?');
  const refundLines = db.prepare('SELECT taxable, tax_amount, tax_breakdown FROM refund_lines WHERE refund_id = ?');
  const sums = new Map<string, { title: string; rate: number; taxable: number; tax: number; refunded: number }>();

  for (const row of registerRows(from, to, ctx).filter((entry) => entry.tax_reduced)) {
    for (const part of row.parts) {
      const sum = sums.get(partKey(part)) ?? { title: part.title, rate: part.rate, taxable: 0, tax: 0, refunded: 0 };
      if (row.refund_id === null) sum.tax += part.amount;
      else sum.refunded -= part.amount;
      sums.set(partKey(part), sum);
    }
    // The bill stores no value per tax, so it is added up from the lines that carry the tax.
    let lines: { taxable: number; taxed: boolean; tax_breakdown: string | null }[];
    if (row.refund_id === null) {
      const stored = new Map((items.all(row.order_id) as { id: number; tax_breakdown: string | null }[])
        .map((item) => [item.id, item.tax_breakdown]));
      lines = lineMoney(row.order_id!).map((line) => ({ taxable: units(line.base), taxed: line.tax !== 0, tax_breakdown: stored.get(line.order_item_id) ?? null }));
    } else {
      lines = (refundLines.all(row.refund_id) as { taxable: number; tax_amount: number; tax_breakdown: string | null }[])
        .map((line) => ({ taxable: -units(line.taxable), taxed: line.tax_amount !== 0, tax_breakdown: line.tax_breakdown }));
    }
    const listed = new Set(row.parts.map(partKey));
    const unnamed = listed.has(partKey(UNNAMED_TAX)) ? sums.get(partKey(UNNAMED_TAX)) : undefined;
    for (const line of lines) {
      const keys = lineTaxes(line.tax_breakdown);
      // Tax the bill does not name belongs to the lines whose taxes it does not name either.
      // With none, it is a rest of taxes that are listed, and so is its value.
      if (unnamed && line.taxed && !keys.some((key) => listed.has(key))) {
        unnamed.taxable += line.taxable;
        continue;
      }
      for (const key of keys) {
        const sum = sums.get(key);
        if (sum) sum.taxable += line.taxable;
      }
    }
  }

  const rows = [...sums.values()].sort((a, b) => a.title.localeCompare(b.title) || a.rate - b.rate);
  const total = (key: 'tax' | 'refunded') => rows.reduce((sum, row) => sum + row[key], 0);
  return {
    rows: rows.map((row) => ({
      title: row.title, rate: row.rate, taxable: money(row.taxable), tax: money(row.tax),
      refunded: money(row.refunded), net: money(row.tax - row.refunded),
    })),
    totals: { tax: money(total('tax')), refunded: money(total('refunded')), net: money(total('tax') - total('refunded')) },
  };
}

export function appointmentsReport(from: string, to: string): AppointmentsReport {
  const db = getDatabase();
  const lines = db.prepare(`SELECT a.id, a.status, l.staff_id, l.status = 'removed' AS removed
    FROM appointments a JOIN appointment_services l ON l.appointment_id = a.id
    WHERE a.business_date BETWEEN ? AND ?`).all(from, to) as { id: string; status: string; staff_id: string | null; removed: number }[];
  const visits = new Map<string, typeof lines>();
  for (const line of lines) {
    if (!visits.has(line.id)) visits.set(line.id, []);
    visits.get(line.id)!.push(line);
  }

  const none = (): AppointmentCounts => ({ booked: 0, done: 0, cancelled: 0, no_show: 0 });
  const totals = none();
  const people = new Map<string | null, AppointmentCounts>();
  for (const all of visits.values()) {
    const { status } = all[0];
    let counted = all.filter((line) => !line.removed);
    // Cancelling a visit with a ticket takes its lines off first: they still say who it was with.
    if (!counted.length && (status === 'cancelled' || status === 'no_show')) counted = all;
    if (!counted.length) continue;
    const add = (counts: AppointmentCounts) => {
      counts.booked += 1;
      if (status === 'done' || status === 'cancelled' || status === 'no_show') counts[status] += 1;
    };
    add(totals);
    for (const staffId of new Set(counted.map((line) => line.staff_id))) {
      if (!people.has(staffId)) people.set(staffId, none());
      add(people.get(staffId)!);
    }
  }

  const name = db.prepare(`SELECT name FROM ${PEOPLE} people WHERE id = ?`);
  return {
    rows: [...people]
      .map(([staff_id, counts]) => ({
        staff_id, name: staff_id ? (name.get(staff_id) as { name: string } | undefined)?.name ?? null : null, ...counts,
      }))
      // Work nobody was chosen for goes last.
      .sort((a, b) => Number(!a.staff_id) - Number(!b.staff_id) || (a.name ?? '').localeCompare(b.name ?? '')),
    totals,
  };
}
