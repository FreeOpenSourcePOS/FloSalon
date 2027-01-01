/**
 * Prepaid on a ticket (docs/design/repeat-visits.md 2.1, 4, 5): selling it, using a session, paying with a voucher
 * that was taxed when sold, and the member discount. Money is in whole minor units.
 * Writers expect to run inside the caller's transaction.
 */
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { businessDateForInstant } from '../../shared/business-date';
import { VOUCHER_METHOD, type ItemSaleRequest, type ItemUseRequest, type TaxTiming } from '../../shared/prepaid-types';
import { getDatabase, now, parseDbTimestamp, parseItemJson } from '../db';
import {
  addEntry, balance, findHolding, giveBackItem, holding, isExpired, itemUse, membershipEnd, newCode, sessionsLeft, sessionValue,
  termsOf, writePeople, type HoldingRow, type StoredTerms,
} from './prepaid';
import { getPlan, mixedTax, prepaidSettings, saleTaxFields, saleTiming, serviceRows, voucherProductId } from './prepaid-plans';
import { fromMinorUnits as money, OrderInputError, retaxItem, shareDiscount, toMinorUnits as units } from './order-totals';
import { storeContext } from './store-context';

const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);
const invalid = (message: string): never => { throw new OrderInputError(message); };
const refuse = (message: string, code: string, status = 409, details: object = {}): never => {
  throw new OrderInputError(message, status, { code, ...details });
};

const orderRow = (id: number | string) => getDatabase().prepare('SELECT * FROM orders WHERE id = ?').get(id) as any;

/** The holding a line sells, if it is a sale line. */
export const saleHolding = (itemId: number): HoldingRow | undefined =>
  getDatabase().prepare('SELECT * FROM prepaid WHERE sale_order_item_id = ? AND replaced_by IS NULL').get(itemId) as HoldingRow | undefined;

const liveItems = (orderId: number | string) => getDatabase().prepare(`SELECT i.*, p.kind AS product_kind, p.sells FROM order_items i
  LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = ? AND i.status <> 'cancelled' ORDER BY i.id`).all(orderId) as any[];

// ── Selling ─────────────────────────────────────────────────────────────────

export interface Sale {
  /** The catalogue row of the line, at the price and with the tax fields of this sale. */
  product: any;
  timing: TaxTiming;
  name: string;
  plan_id: string | null;
  terms: StoredTerms;
}

const productRow = (id: string) => getDatabase().prepare('SELECT * FROM products WHERE id = ?').get(id) as any;

/** What a line with `sale` sells. Writes nothing but, the first time, the voucher's catalogue row. */
export function readSale(item: any, customerId: unknown): Sale {
  const input = (item.sale ?? {}) as ItemSaleRequest;
  if (item.quantity !== undefined && Number(item.quantity) !== 1) invalid('Sell one on each line');
  if (Array.isArray(item.addons) && item.addons.length) invalid('Add-ons cannot be added to this');

  if (input.plan_id === undefined) {
    const value = typeof input.value === 'number' && Number.isFinite(input.value) ? money(units(input.value)) : 0;
    if (!(value > 0)) invalid('The voucher value must be more than zero');
    if (Number(item.discount_amount) > 0) invalid('A gift voucher is sold at its value, without a discount');
    const timing = saleTiming('voucher', []);
    const product = productRow(voucherProductId());
    const months = prepaidSettings().voucher_valid_months;
    return {
      product: { ...product, price: value, ...saleTaxFields([]) }, timing, name: product.name, plan_id: null,
      terms: { groups: [], prices: [], services_percent: 0, products_percent: 0, valid_count: months, valid_unit: months ? 'month' : null },
    };
  }

  if (input.value !== undefined) invalid('A plan is sold at its price');
  const plan = getPlan(input.plan_id);
  if (!plan.is_active) refuse('This plan is not on sale', 'not_active');
  if (!customerId) refuse('Choose a client first', 'needs_client', 400);
  const groups = plan.groups.map((group) => ({ ...group, rows: serviceRows(group.service_ids) }));
  const services = groups.flatMap((group) => group.rows);
  const prices = groups.map((group) => money(Math.round(sum(group.rows.map((row) => units(row.price))) / (group.rows.length || 1))));
  const list = sum(groups.map((group, index) => group.sessions * units(prices[index])));
  const hasRest = !!(plan.services_percent || plan.products_percent) || units(plan.price) > list;
  const timing = saleTiming(plan.kind, services, hasRest);
  if (plan.kind === 'package' && timing === 'sale' && mixedTax(services)) {
    refuse('These services are taxed differently. Make two packages.', 'mixed_tax', 400);
  }
  return {
    product: { ...productRow(plan.product_id), name: plan.name, price: plan.price, ...saleTaxFields(services) },
    timing, name: plan.name, plan_id: plan.id,
    terms: {
      groups: groups.map(({ rows, service_ids, sessions }) => ({ service_ids, sessions, service_names: rows.map((row) => row.name) })),
      prices, services_percent: plan.services_percent, products_percent: plan.products_percent,
      valid_count: plan.valid_count, valid_unit: plan.valid_unit,
    },
  };
}

/** The holding of a sale line that was just written: pending until its bill is paid. */
export function createHolding(orderId: number | bigint, itemId: number, userId: string, sale: Sale, input: ItemSaleRequest): void {
  const db = getDatabase();
  const { customer_id } = orderRow(Number(orderId)) as { customer_id: string | null };
  const kind = sale.product.sells as HoldingRow['kind'];
  const id = randomUUID();
  let holder = customer_id;
  let receiver: string | null = null;
  if (kind === 'voucher') {
    holder = input.receiver?.customer_id ?? null;
    if (holder && !db.prepare('SELECT 1 FROM customers WHERE id = ? AND erased_at IS NULL').get(holder)) invalid('Client not found');
    receiver = typeof input.receiver?.name === 'string' ? input.receiver.name.trim().slice(0, 80) || null : null;
  }
  db.prepare(`INSERT INTO prepaid (id, kind, plan_id, code, customer_id, buyer_customer_id, receiver_name, name, terms, price, tax_at,
      status, sale_order_item_id, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`).run(
    id, kind, sale.plan_id, kind === 'voucher' ? newCode() : null, holder, customer_id, receiver, sale.name, JSON.stringify(sale.terms),
    sale.product.price, sale.timing, itemId, userId, now(), now(),
  );
  if (kind === 'package' && input.people !== undefined) writePeople(id, input.people);
  db.prepare('UPDATE order_items SET prepaid_id = ? WHERE id = ?').run(id, itemId);
}

// ── Using sessions ──────────────────────────────────────────────────────────

export interface TicketContext {
  /** Null for a preview. */
  orderId: number | null;
  customerId: string | null;
}

const soldHere = (row: HoldingRow, orderId: number | null): boolean => orderId !== null && row.sale_order_item_id !== null
  && !!getDatabase().prepare('SELECT 1 FROM order_items WHERE id = ? AND order_id = ?').get(row.sale_order_item_id, orderId);

/** The holder or a named person must be the ticket's client or, on a group ticket, one of its visit clients. */
function mayUse(row: HoldingRow, { orderId, customerId }: TicketContext): boolean {
  if (row.status === 'pending' && soldHere(row, orderId)) return true;
  const db = getDatabase();
  const here = new Set([customerId, ...(orderId === null ? [] : (db.prepare(`SELECT a.customer_id AS id FROM appointments a
    WHERE a.status NOT IN ('cancelled', 'no_show') AND (a.order_id = @orderId OR a.id IN (SELECT l.appointment_id
      FROM appointment_services l JOIN order_items i ON i.id = l.order_item_id WHERE i.order_id = @orderId AND l.status <> 'removed'))`)
    .all({ orderId }) as { id: string | null }[]).map((visit) => visit.id))].filter(Boolean));
  const people = db.prepare('SELECT customer_id FROM prepaid_people WHERE prepaid_id = ?').all(row.id) as { customer_id: string }[];
  return [row.customer_id, ...people.map((person) => person.customer_id)].some((id) => id !== null && here.has(id));
}

/** Whether `quantity` sessions of a group can be used for a service on a ticket; `left` are the group's. */
export function checkUse(row: HoldingRow, ticket: TicketContext, productId: string, group: number, quantity: number, left: number): void {
  if (row.status === 'replaced') refuse('This code was replaced by a new one', 'replaced');
  // Sold and used on one ticket only when it was taxed at the sale.
  const usable = row.status === 'active' || (row.status === 'pending' && row.tax_at === 'sale' && soldHere(row, ticket.orderId));
  if (row.kind === 'voucher' || !usable) refuse('This is not active', 'not_active');
  if (isExpired(row)) refuse('This has expired', 'expired');
  // A renewal gives nothing while the membership before it still runs, also on the ticket that sells it.
  const before = row.status === 'pending' && row.kind === 'membership' ? membershipEnd(row.plan_id, row.customer_id) : null;
  const { today } = storeContext();
  if ((row.starts_on && row.starts_on > today) || (before && before >= today)) refuse('This has not started yet', 'not_active');
  if (!mayUse(row, ticket)) refuse('This belongs to another client', 'not_holder');
  if (!termsOf(row).groups[group]?.service_ids.includes(productId)) refuse('This does not cover the service', 'not_covered');
  if (left < quantity) refuse('Not enough sessions are left', 'not_enough');
}

/** What the session takes off the service: all of it when taxed at the sale, else all but the session's value. */
export const coverOf = (timing: TaxTiming, service: number, value: number): number =>
  (timing === 'sale' ? service : Math.max(0, service - value));

const serviceUnits = (item: { unit_price: number; quantity: number }) => units(item.unit_price) * item.quantity;

export const needsIncludedTax = () => refuse('This service\u2019s price does not include tax, so it cannot be used here', 'not_covered');

export function applyUse(orderId: number | string, itemId: number | string, use: ItemUseRequest, userId: string): void {
  const db = getDatabase();
  const order = orderRow(orderId);
  const item = db.prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?').get(itemId, orderId) as any;
  if (!order || !item) throw new OrderInputError('Item not found in this order', 404);
  if (item.status === 'cancelled' || order.status === 'cancelled') throw new OrderInputError('This item is cancelled', 409);
  if (saleHolding(item.id)) invalid('This line sells it');
  const group = Number(use?.group);
  // The same request again.
  if (item.prepaid_group === group && item.prepaid_id === use?.prepaid_id) return;
  releaseLine(item.id, userId);

  const row = findHolding(use?.prepaid_id) ?? refuse('Not found', 'not_active', 404);
  checkUse(row, { orderId: order.id, customerId: order.customer_id }, item.product_id, group, item.quantity,
    Number.isInteger(group) && termsOf(row).groups[group] ? sessionsLeft(row, group) : 0);
  if (row.tax_at === 'use' && item.tax_type === 'exclusive') needsIncludedTax();
  const value = sessionValue(row, group, item.quantity);
  addEntry({
    prepaidId: row.id, group, sessions: -item.quantity, amount: -value.amount, base: -value.base, reason: 'used',
    orderItemId: item.id, userId,
  });
  retaxItem(item.id, { discount: 0, cover: money(coverOf(row.tax_at, serviceUnits(item), value.amount)) });
  db.prepare('UPDATE order_items SET prepaid_id = ?, prepaid_group = ?, member_discount = 0 WHERE id = ?').run(row.id, group, item.id);
}

/** Takes what a line uses off it, on a ticket that is not paid. A sale line stays as it is. */
export function releaseLine(itemId: number, userId: string | null): void {
  const db = getDatabase();
  const item = db.prepare('SELECT id, prepaid_group, prepaid_cover FROM order_items WHERE id = ?').get(itemId) as
    { id: number; prepaid_group: number | null; prepaid_cover: number };
  if (item.prepaid_group === null && !item.prepaid_cover) return;
  giveBackItem(item.id, { userId });
  retaxItem(item.id, { cover: 0 });
  db.prepare('UPDATE order_items SET prepaid_id = NULL, prepaid_group = NULL WHERE id = ?').run(item.id);
}

/** A line is cancelled: what it used comes back, and what it sold is not sold. */
export function cancelLine(itemId: number, userId: string): void {
  const sold = saleHolding(itemId);
  if (!sold) return releaseLine(itemId, userId);
  const db = getDatabase();
  // Used the same day on this ticket.
  const uses = db.prepare('SELECT DISTINCT order_item_id AS id FROM prepaid_entries WHERE prepaid_id = ? AND order_item_id IS NOT NULL')
    .all(sold.id) as { id: number }[];
  for (const use of uses) {
    if (itemUse(use.id).some((held) => held.prepaidId === sold.id)) releaseLine(use.id, userId);
  }
  db.prepare("UPDATE prepaid SET status = 'cancelled', updated_at = ?, version = version + 1 WHERE id = ? AND status = 'pending'").run(now(), sold.id);
}

export function restoreSale(itemId: number): void {
  getDatabase().prepare("UPDATE prepaid SET status = 'pending', updated_at = ?, version = version + 1 WHERE sale_order_item_id = ? AND status = 'cancelled'")
    .run(now(), itemId);
}

/** The part of a line that a package pays: the value of a session taxed when used. */
export function packagePaid(item: { id: number; prepaid_id: string | null; prepaid_group: number | null; total: number }): number {
  if (item.prepaid_group === null || findHolding(item.prepaid_id)?.tax_at !== 'use') return 0;
  return Math.min(units(item.total), sum(itemUse(item.id).map((use) => use.amount)));
}

/** Whether packages pay every line, so that the bill's rounding is theirs too: no one is asked for a few paise. */
export const allPackagePaid = (items: Parameters<typeof packagePaid>[0][]): boolean =>
  items.every((item) => units(item.total) === packagePaid(item));

/** What the package method has to pay of an order. */
export function orderPackagePaid(orderId: number | string): number {
  const items = liveItems(orderId);
  const paid = sum(items.map(packagePaid));
  return paid && allPackagePaid(items) ? units(orderRow(orderId).total) : paid;
}

// ── Member discount ─────────────────────────────────────────────────────────

/** The percents of the memberships the ticket's client held on the day the ticket was opened. */
export function memberPercents(customerId: string | null, openedAt: string | null): { services: number; products: number } {
  if (!customerId) return { services: 0, products: 0 };
  const { timezone, businessDayStart, today } = storeContext();
  const day = openedAt ? businessDateForInstant({ instant: parseDbTimestamp(openedAt), timezone, startTime: businessDayStart }) : today;
  const held = (getDatabase().prepare(`SELECT terms FROM prepaid WHERE kind = 'membership' AND customer_id = ? AND status = 'active'
    AND starts_on <= ? AND (ends_on IS NULL OR ends_on >= ?)`).all(customerId, day, day) as { terms: string }[])
    .map((row) => JSON.parse(row.terms) as StoredTerms);
  return {
    services: Math.max(0, ...held.map((terms) => terms.services_percent)),
    products: Math.max(0, ...held.map((terms) => terms.products_percent)),
  };
}

/** A member's percent off a line: of its full price, and no more than what a voucher left of it. */
export function memberOff(percents: { services: number; products: number }, retail: boolean, full: number, cover: number): number {
  const percent = retail ? percents.products : percents.services;
  return Math.max(0, Math.min(new Decimal(full).mul(percent).div(100).toDecimalPlaces(0).toNumber(), full - cover));
}

/**
 * Brings an unpaid ticket's lines in line with who it is for: a session of someone else's package comes off, and the
 * client's member discount is put on, unless a larger one was given by hand.
 */
export function syncPrepaid(orderId: number | string): void {
  const db = getDatabase();
  const order = orderRow(orderId);
  for (const item of liveItems(orderId)) {
    if (item.prepaid_group === null) continue;
    if (!mayUse(holding(item.prepaid_id), { orderId: order.id, customerId: order.customer_id })) releaseLine(item.id, null);
  }
  const percents = memberPercents(order.customer_id, order.created_at);
  const member = !!(percents.services || percents.products);
  for (const item of liveItems(orderId)) {
    if (!member && !item.member_discount) continue;
    const addons = sum((parseItemJson(item).addons ?? []).map((addon: any) => units(Number(addon?.price) || 0)));
    const full = (units(item.unit_price) + addons) * item.quantity;
    const off = item.sells || item.prepaid_group !== null ? 0
      : memberOff(percents, item.product_kind === 'retail', full, units(item.prepaid_cover));
    const given = units(item.discount_amount);
    const hand = item.member_discount > 0 ? 0 : given;
    const next = Math.max(hand, off);
    if (next !== given) retaxItem(item.id, { discount: money(next) });
    db.prepare('UPDATE order_items SET member_discount = ? WHERE id = ?').run(off > hand ? money(next) : 0, item.id);
  }
}

// ── What may pay for what ───────────────────────────────────────────────────

/** What of a bill has been paid by a method, less corrections and not counting refunds. */
export const paidBy = (billId: number, method: string): number => units((getDatabase()
  .prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE bill_id = ? AND method = ? AND kind != 'refund'")
  .get(billId, method) as { n: number }).n);

/** What the lines of an order that sell something prepaid come to; with `kind`, only those. */
const prepaidSales = (orderId: number, kind: string | null): number => units((getDatabase()
  .prepare(`SELECT COALESCE(SUM(i.total), 0) AS n FROM order_items i JOIN products p ON p.id = i.product_id
    WHERE i.order_id = ? AND i.status != 'cancelled' AND p.sells IS NOT NULL AND p.sells = COALESCE(?, p.sells)`)
  .get(orderId, kind) as { n: number }).n);

/**
 * Points buy nothing prepaid, and neither they nor a voucher buy a voucher. `amount` would be on top of what was
 * paid so, less `leaving`, the payment it corrects. With no amount it checks a bill whose lines have changed.
 */
export function refuseBuying(
  bill: { id: number; order_id: number; total: number }, method: string, amount: number, leaving?: { method: string; amount: number },
): void {
  if (method !== 'wallet' && method !== VOUCHER_METHOD) return;
  const sales = prepaidSales(bill.order_id, method === 'wallet' ? null : 'voucher');
  const counted = method === 'wallet' ? ['wallet'] : ['wallet', VOUCHER_METHOD];
  const paid = sum(counted.map((one) => paidBy(bill.id, one) - (leaving?.method === one ? leaving.amount : 0)));
  const allowed = units(bill.total) - sales - paid;
  if (sales && amount + paid > 0 && amount > allowed) {
    throw new OrderInputError(method === 'wallet' ? 'Points cannot buy a package, membership or voucher' : 'A voucher cannot buy a voucher',
      amount ? 400 : 409, { balance: money(Math.max(0, allowed)) });
  }
}

// ── A voucher that was taxed when sold ──────────────────────────────────────

/**
 * Takes up to `amount` off the lines of an unpaid bill, as it is already taxed. Returns nothing paid: call
 * recalculateOrder() after it. `due` is what is still to pay.
 */
export function coverWithVoucher(
  bill: { order_id: number }, row: HoldingRow, amount: number, due: number, userId: string, requestId: string | null,
): void {
  const db = getDatabase();
  if (orderRow(bill.order_id).discount_amount > 0) invalid('Take the bill discount off to use this voucher');
  const lines = liveItems(bill.order_id)
    .filter((item) => !item.sells && item.tax_type !== 'exclusive')
    .map((item) => ({ item, open: units(item.total) - packagePaid(item) }))
    .filter((line) => line.open > 0);
  const total = Math.min(amount, due, sum(lines.map((line) => line.open)));
  if (total <= 0) refuse('Nothing on this bill can be paid with this voucher', 'not_covered');
  const shares = shareDiscount(lines.map((line) => new Decimal(line.open)), new Decimal(total), 0).map((share) => share.toNumber());
  let left = balance(row.id);
  lines.forEach(({ item }, index) => {
    const share = shares[index];
    if (!share) return;
    const base = share >= left.amount ? left.base : Math.round((left.base * share) / left.amount);
    left = { sessions: 0, amount: left.amount - share, base: left.base - base };
    addEntry({
      prepaidId: row.id, amount: -share, base: -base, reason: 'used', orderItemId: item.id, userId,
      requestId: requestId && shares.findIndex((value) => value > 0) === index ? `pay:${requestId}` : null,
    });
    retaxItem(item.id, { cover: money(units(item.prepaid_cover) + share) });
    db.prepare('UPDATE order_items SET prepaid_id = COALESCE(prepaid_id, ?) WHERE id = ?').run(row.id, item.id);
  });
}
