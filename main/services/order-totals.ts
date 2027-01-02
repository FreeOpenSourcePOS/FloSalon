import Decimal from 'decimal.js';
import { getAllSettings, getDatabase, now, parseItemJson, withTxn } from '../db';
import { getCurrencyFractionDigits, resolveTenantCurrency } from '../countries';
import type { CountryPack, TaxBehavior } from '../tax-packs/types';
import { aggregateTaxBreakdown, calculateItemTax, type TaxBreakdown } from './tax';
import { TaxEngine, type TaxCalculation } from './tax-engine';
import { getActivePack, getPackVersion } from './tax-packs';
import { ownRateCategory, ownRatesPack } from './own-rates';
import { ownTerms } from './staff';
import { moveStock, roundQuantity } from './stock';
import { followItem } from './visit-ticket';
import { onBillPaid } from './bill-hooks';
import { approve, discountLimit } from './approval';
import { hasPermission } from './authorization';
import { audit } from './audit';
import type { Approval } from '../../shared/money-types';
import { findHolding, itemUse, sessionsLeft, sessionValue, termsOf } from './prepaid';
import {
  applyUse, cancelLine, checkUse, coverOf, createHolding, memberOff, memberPercents, needsIncludedTax, packagePaid, readSale,
  refuseBuying, releaseLine, restoreSale, saleHolding, syncPrepaid, type Sale,
} from './prepaid-ticket';
import { VOUCHER_METHOD } from '../../shared/prepaid-types';

/**
 * How an order is taxed. It is fixed when the order is created, so changing packs or registration never re-prices
 * an open order. `legacy` uses the product's own tax_type and tax_rate; `own` does too, for a registered Indian
 * store without a pack, and takes the bill discount off before tax.
 */
export type TaxMode =
  | { mode: 'legacy' }
  | { mode: 'own' }
  | { mode: 'composition' }
  | { mode: 'unregistered'; pack?: CountryPack }
  | { mode: 'pack'; pack: CountryPack };

interface Store {
  country: string;
  currency: string;
  digits: number;
  stateCode: string;
  registered: boolean;
  /** An Indian composition dealer, who may not collect tax. */
  composition: boolean;
}

interface Line {
  id: string;
  unit: Decimal;
  quantity: number;
  discount: Decimal;
  /** Taken off by a session or a voucher already taxed. Like a discount in the sums, but not one. */
  cover?: Decimal;
  /** What of the line a package pays; a bill discount does not reach it. */
  paid?: Decimal;
  /** A sale that is taxed when it is used. */
  exempt?: boolean;
  /** Set for a stored line: the category and price basis it was sold under. */
  soldAs?: { categoryId: string | null; behavior: TaxBehavior };
  taxCategoryId?: string | null;
  kind?: 'service' | 'retail';
  /** A service in India, taxed where it is performed. */
  localSupply?: boolean;
  taxType: string;
  taxRate: number;
  /** Stored legacy tax, kept as charged. */
  legacyTax?: { amount: number; breakdown: TaxBreakdown[] };
}

export interface LineTotals {
  unit_price: number;
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  tax_breakdown: TaxBreakdown[];
  tax_type: string;
  total: number;
  tax_snapshot: string | null;
}

export interface OrderTotals {
  lines: LineTotals[];
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  /** The part of tax_amount already contained in the prices. */
  inclusive_tax_amount: number;
  tax_breakdown: TaxBreakdown[];
  round_off: number;
  total: number;
  tax_snapshot: string | null;
}

export class OrderInputError extends Error {
  constructor(message: string, readonly status = 400, readonly details: object = {}) {
    super(message);
    this.name = 'OrderInputError';
  }
}

export function loadStore(): Store {
  const settings = getAllSettings();
  const country = (settings.country || 'IN').toUpperCase();
  const currency = resolveTenantCurrency(settings.currency, country);
  const registered = settings.tax_registered === 'true';
  return {
    country, currency, digits: getCurrencyFractionDigits(currency), stateCode: settings.state_code || '', registered,
    composition: country === 'IN' && registered && settings.tax_scheme === 'composition',
  };
}

/** Outside India an unregistered store is only untaxed with a pack; without one nothing changes from v1. */
export function currentMode(store: Store): TaxMode {
  if (store.composition) return { mode: 'composition' };
  const pack = getActivePack();
  const india = store.country === 'IN';
  if (!store.registered && (india || pack)) return { mode: 'unregistered', ...(pack ? { pack } : {}) };
  if (pack) return { mode: 'pack', pack };
  return { mode: india ? 'own' : 'legacy' };
}

function storedMode(snapshotJson: string | null): TaxMode {
  if (!snapshotJson) return { mode: 'legacy' };
  const snapshot = JSON.parse(snapshotJson);
  if (snapshot.mode === 'own' || snapshot.mode === 'composition') return { mode: snapshot.mode };
  if (snapshot.mode === 'unregistered' && !snapshot.packId) return { mode: 'unregistered' };
  const pack = getPackVersion(snapshot.packId, snapshot.packVersion);
  if (!pack) throw new OrderInputError(`Tax pack ${snapshot.packId}@${snapshot.packVersion} used by this order is missing`, 409);
  return { mode: snapshot.mode === 'unregistered' ? 'unregistered' : 'pack', pack };
}

function amount(value: unknown, name: string, digits: number): Decimal {
  if (value === undefined || value === null || value === '') return new Decimal(0);
  const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(parsed) || parsed < 0) throw new OrderInputError(`${name} must be zero or more`);
  return new Decimal(parsed).toDecimalPlaces(digits, Decimal.ROUND_HALF_UP);
}

function addonsPerUnit(addons: unknown, digits: number): Decimal {
  if (addons === undefined || addons === null) return new Decimal(0);
  if (!Array.isArray(addons)) throw new OrderInputError('addons must be a list');
  return addons.reduce((sum: Decimal, addon) => sum.plus(amount(addon?.price, 'Add-on price', digits)), new Decimal(0));
}

/**
 * The items with add-ons at the catalogue's price. One that is not in the catalogue costs what the request says only
 * when `userId` may set catalogue prices, else nothing.
 */
function withCatalogueAddons(items: any[], digits: number, userId?: string): any[] {
  const mayType = !!userId && hasPermission(userId, 'catalog.manage');
  const find = getDatabase().prepare('SELECT name, price FROM addons WHERE id = ? AND is_active = 1');
  return items.map((item) => {
    if (item?.addons === undefined || item.addons === null) return item;
    addonsPerUnit(item.addons, digits); // still refuses a list that makes no sense
    const addons = (item.addons as any[]).map((addon) => {
      const known = addon?.id ? find.get(addon.id) as { name: string; price: number } | undefined : undefined;
      if (addon?.id && !known) throw new OrderInputError('Add-on not found');
      if (known) return { ...addon, name: known.name, price: Number(known.price) };
      return { ...addon, price: mayType ? amount(addon?.price, 'Add-on price', digits).toNumber() : 0 };
    });
    return { ...item, addons };
  });
}

function readProduct(item: any): any {
  const product = getDatabase().prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL').get(item?.product_id) as any;
  if (!product) throw new OrderInputError(`Product ${item?.product_id} not found`);
  // Packages, memberships and vouchers are sold with `sale`, which says what is sold.
  if (product.sells) throw new OrderInputError(`${product.name} is sold from the packages and vouchers`);
  return product;
}

/** Selling and using prepaid takes its own permission. */
function requirePrepaid(items: any[], userId: string | undefined): void {
  if (items.some((item) => item?.sale || item?.use) && !(userId && hasPermission(userId, 'prepaid.use'))) {
    throw new OrderInputError('You do not have permission to sell or use packages and vouchers', 403);
  }
}

/** A sale line is one of it, without add-ons and without a person: commission is paid when the work is done. */
const asSold = (item: any) => ({ ...item, quantity: 1, addons: null, performed_by_user_id: null });

/** The items as they are written: a covered line takes no other discount. */
const asWritten = (items: any[], sales: (Sale | undefined)[]) =>
  items.map((item, index) => (sales[index] ? asSold(item) : item?.use ? { ...item, discount_amount: 0 } : item));

const saleProductOf = (sale: Sale) =>
  (sale.timing === 'use' ? { ...sale.product, tax_type: 'none', tax_rate: 0, tax_category_id: null } : sale.product);

/** The product at the price of the person doing the service. A price in the request is never read. */
function pricedFor(product: any, staffId: unknown): any {
  if (product.kind === 'retail') return product;
  return { ...product, price: ownTerms(staffId, product.id).price ?? product.price };
}

function requestedLine(item: any, product: any, index: number, store: Store): Line {
  const quantity = item.quantity === undefined ? 1 : Number(item.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100_000) {
    throw new OrderInputError(`Quantity for ${product.name} must be a whole number of at least 1`);
  }
  const price = amount(product.price, `Price of ${product.name}`, store.digits);
  const unit = price.plus(addonsPerUnit(item.addons, store.digits));
  const discount = amount(item.discount_amount, 'Discount', store.digits);
  if (discount.gt(unit.mul(quantity))) throw new OrderInputError(`Discount on ${product.name} is more than its price`);
  return {
    id: `new-${index + 1}`,
    unit,
    quantity,
    discount,
    taxCategoryId: product.tax_category_id,
    // The catalogue row of a plan or voucher is a product only to keep it out of the calendar.
    kind: product.kind === 'retail' && !product.sells ? 'retail' : 'service',
    localSupply: store.country === 'IN' && (product.kind !== 'retail' || !!product.sells),
    taxType: product.tax_type || 'none',
    taxRate: Number(product.tax_rate) || 0,
  };
}

function storedLine(row: any, store: Store): Line {
  const item = parseItemJson(row);
  const snapshot = row.tax_snapshot ? JSON.parse(row.tax_snapshot) : null;
  const sold = snapshot?.line ?? null;
  return {
    id: String(row.id),
    unit: new Decimal(row.unit_price).plus(addonsPerUnit(item.addons, store.digits)),
    quantity: row.quantity,
    discount: new Decimal(row.discount_amount || 0),
    cover: new Decimal(row.prepaid_cover || 0),
    paid: new Decimal(fromMinorUnits(packagePaid(row))),
    ...(sold ? { soldAs: { categoryId: sold.categoryId, behavior: sold.taxBehavior } } : {}),
    localSupply: snapshot?.supply === 'local',
    taxType: row.tax_type || 'none',
    taxRate: 0,
    legacyTax: { amount: row.tax_amount || 0, breakdown: Array.isArray(item.tax_breakdown) ? item.tax_breakdown : [] },
  };
}

const grossOf = (line: Line, digits: number) =>
  Decimal.max(0, line.unit.mul(line.quantity).minus(line.discount).minus(line.cover ?? 0)).toDecimalPlaces(digits, Decimal.ROUND_HALF_UP);

/** Spreads a bill discount over the lines in proportion to their value, to the last minor unit. */
export function shareDiscount(grosses: Decimal[], discount: Decimal, digits: number): Decimal[] {
  const sum = grosses.reduce((total, gross) => total.plus(gross), new Decimal(0));
  let left = discount;
  let base = sum;
  return grosses.map((gross) => {
    const share = base.isZero() ? new Decimal(0) : Decimal.min(gross, left.mul(gross).div(base).toDecimalPlaces(digits, Decimal.ROUND_HALF_UP));
    left = left.minus(share);
    base = base.minus(gross);
    return share;
  });
}

function runPack(pack: CountryPack, lines: Line[], extraDiscounts: Decimal[] | null, customer: any, store: Store): TaxCalculation {
  return TaxEngine.calculate({
    pack,
    currency: store.currency,
    country: store.country,
    businessType: 'salon',
    storeStateCode: store.stateCode,
    customer: customer ? { registrationNumber: customer.gstin || undefined, stateCode: customer.customer_state_code || undefined } : null,
    transactionDate: now(),
    lines: lines.map((line, index) => {
      // A category chosen under another pack falls back to this pack's default.
      const known = line.taxCategoryId && pack.categories.some((category) => category.id === line.taxCategoryId);
      return {
        lineId: line.id,
        kind: 'product',
        productKind: line.kind,
        localSupply: line.localSupply,
        quantity: String(line.quantity),
        unitPrice: line.unit.toString(),
        discount: line.discount.plus(line.cover ?? 0).plus(extraDiscounts?.[index] ?? 0).toString(),
        ...(line.exempt ? { transactionExempt: true } : {}),
        ...(line.soldAs
          ? { taxCategoryId: line.soldAs.categoryId ?? undefined, taxBehavior: line.soldAs.behavior }
          : {
              taxCategoryId: known ? line.taxCategoryId! : undefined,
              // 'none' is the column default, so it means "follow the pack"; use an untaxed category to exempt a product.
              taxBehavior: categoryIsExempt(pack, known ? line.taxCategoryId! : undefined)
                ? undefined
                : line.taxType === 'inclusive' || line.taxType === 'exclusive' ? line.taxType : undefined,
            }),
      };
    }),
  });
}

const categoryIsExempt = (pack: CountryPack, id?: string) =>
  pack.categories.find((category) => category.id === id)?.defaultBehavior === 'exempt';

function engineBreakdown(line: TaxCalculation['lines'][number]): TaxBreakdown[] {
  return line.components
    .filter((component) => Number(component.amount) !== 0)
    .map((component) => ({ title: component.label, rate: Number(component.rate ?? 0), amount: Number(component.amount) }));
}

function legacyPayable(value: Decimal, store: Store): Decimal {
  return value.toDecimalPlaces(store.currency === 'INR' ? 0 : store.digits, Decimal.ROUND_HALF_UP);
}

/** The single place order, bill and preview totals come from. */
function computeTotals(mode: TaxMode, lines: Line[], customer: any, billDiscount: Decimal, store: Store): OrderTotals {
  const { digits } = store;
  const sum = (values: Decimal[]) => values.reduce((total, value) => total.plus(value), new Decimal(0));
  const grosses = lines.map((line) => grossOf(line, digits));
  const subtotal = sum(grosses);
  const paid = sum(lines.map((line) => line.paid ?? new Decimal(0)));
  // What a bill discount can take from: not what a package pays.
  const open = grosses.map((gross, index) => Decimal.max(0, gross.minus(lines[index].paid ?? 0)));

  if (mode.mode === 'pack' || mode.mode === 'own') {
    const priced = mode.mode === 'pack' ? lines
      : lines.map((line) => (line.soldAs ? line : { ...line, taxCategoryId: ownRateCategory(line.taxType, line.taxRate) }));
    const pack = mode.mode === 'pack' ? mode.pack
      : ownRatesPack(priced.map((line) => line.soldAs?.categoryId ?? line.taxCategoryId ?? ''));
    const discount = Decimal.min(billDiscount, subtotal.minus(paid));
    const final = runPack(pack, priced, discount.isZero() ? null : shareDiscount(open, discount, digits), customer, store);
    const inclusive = (calculation: TaxCalculation) =>
      sum(calculation.lines.filter((line) => line.taxBehavior === 'inclusive').map((line) => new Decimal(line.taxAmount)));
    return {
      lines: lines.map((line, index) => {
        // After the bill discount, so item taxes add up to the order's tax.
        const result = final.lines[index];
        const tax = new Decimal(result.taxAmount);
        return {
          unit_price: line.unit.toNumber(),
          subtotal: grosses[index].toNumber(),
          discount_amount: line.discount.toNumber(),
          tax_amount: tax.toNumber(),
          tax_breakdown: engineBreakdown(result),
          tax_type: result.taxBehavior === 'exempt' ? 'none' : result.taxBehavior,
          total: grosses[index].plus(result.taxBehavior === 'inclusive' ? 0 : tax).toNumber(),
          tax_snapshot: JSON.stringify({
            mode: mode.mode, packId: final.packId, packVersion: final.packVersion, line: result,
            ...(line.localSupply ? { supply: 'local' } : {}),
          }),
        };
      }),
      subtotal: subtotal.toNumber(),
      discount_amount: discount.toNumber(),
      tax_amount: Number(final.taxAmount),
      inclusive_tax_amount: inclusive(final).toNumber(),
      tax_breakdown: aggregateTaxBreakdown(final.lines.map(engineBreakdown), digits),
      round_off: Number(final.payableRoundingAdjustment),
      total: Number(final.payableTotal),
      tax_snapshot: JSON.stringify({ mode: mode.mode, ...final.snapshot }),
    };
  }

  const untaxed = mode.mode === 'unregistered' || mode.mode === 'composition';
  // An older open order in India still takes new items, but only a regular registered store may tax them.
  const mayCharge = store.country !== 'IN' || (store.registered && !store.composition);
  const taxes = lines.map((line, index) => {
    const none = { amount: 0, breakdown: [] as TaxBreakdown[], type: 'none' };
    if (untaxed) return none;
    if (line.legacyTax) return { ...line.legacyTax, type: line.taxType };
    if (!mayCharge) return none;
    const result = calculateItemTax(
      { country: store.country, business_type: 'salon', state_code: store.stateCode },
      { tax_type: line.taxType, tax_rate: line.taxRate, kind: line.kind },
      grosses[index].toNumber(),
      customer ?? null,
      digits,
    );
    return { amount: result.tax_amount, breakdown: result.tax_breakdown, type: result.tax_type };
  });
  const added = sum(taxes.map((tax) => new Decimal(tax.type === 'inclusive' ? 0 : tax.amount)));
  const tax = sum(taxes.map((entry) => new Decimal(entry.amount)));
  // Without a pack a bill discount reduces the total but not the tax, as in v1.
  const discount = mode.mode === 'legacy' && paid.isZero() ? billDiscount : Decimal.min(billDiscount, subtotal.minus(paid));
  const exact = Decimal.max(0, subtotal.plus(added).minus(discount)).toDecimalPlaces(digits, Decimal.ROUND_HALF_UP);
  const total = legacyPayable(exact, store);
  const stampPack = mode.mode === 'unregistered' ? mode.pack : undefined;
  const stamp = untaxed
    ? JSON.stringify({ mode: mode.mode, ...(stampPack ? { packId: stampPack.id, packVersion: stampPack.version } : {}) })
    : null;
  return {
    lines: lines.map((line, index) => ({
      unit_price: line.unit.toNumber(),
      subtotal: grosses[index].toNumber(),
      discount_amount: line.discount.toNumber(),
      tax_amount: taxes[index].amount,
      tax_breakdown: taxes[index].breakdown,
      tax_type: taxes[index].type,
      total: grosses[index].plus(taxes[index].type === 'inclusive' ? 0 : taxes[index].amount).toNumber(),
      tax_snapshot: stamp,
    })),
    subtotal: subtotal.toNumber(),
    discount_amount: discount.toNumber(),
    tax_amount: tax.toNumber(),
    inclusive_tax_amount: tax.minus(added).toNumber(),
    tax_breakdown: aggregateTaxBreakdown(taxes.map((entry) => entry.breakdown), digits),
    round_off: total.minus(exact).toNumber(),
    total: total.toNumber(),
    tax_snapshot: stamp,
  };
}

function loadCustomer(id: unknown): any {
  return id ? getDatabase().prepare('SELECT * FROM customers WHERE id = ?').get(id) ?? null : null;
}

function requireItems(items: unknown): asserts items is any[] {
  if (!Array.isArray(items) || items.length === 0) throw new OrderInputError('At least one item is required');
}

/** A line of a preview that uses a session: checked and covered as on a ticket, without writing. */
function previewUse(line: Line, item: any, product: any, customerId: string | null, taken: Map<string, number>): void {
  const row = findHolding(item.use.prepaid_id);
  if (!row) throw new OrderInputError('Not found', 404, { code: 'not_active' });
  const group = Number(item.use.group);
  const key = `${row.id}|${group}`;
  const left = (termsOf(row).groups[group] ? sessionsLeft(row, group) : 0) - (taken.get(key) ?? 0);
  checkUse(row, { orderId: null, customerId }, product.id, group, line.quantity, left);
  if (row.tax_at === 'use' && product.tax_type === 'exclusive') needsIncludedTax();
  taken.set(key, (taken.get(key) ?? 0) + line.quantity);
  const service = toMinorUnits(Number(product.price)) * line.quantity;
  line.cover = new Decimal(fromMinorUnits(coverOf(row.tax_at, service, sessionValue(row, group, line.quantity).amount)));
}

/** What an order with these items would come to; `POST /api/tax/preview`. */
export function previewOrder(body: any, userId?: string) {
  const items = body?.items;
  requireItems(items);
  requirePrepaid(items, userId);
  const store = loadStore();
  const customerId: string | null = body.customer_id || null;
  const sales = items.map((item) => (item?.sale ? readSale(item, customerId) : undefined));
  const products = items.map((item, index) => {
    const sale = sales[index];
    return sale ? saleProductOf(sale) : pricedFor(readProduct(item), item.performed_by_user_id || body.stylist_id);
  });
  const percents = memberPercents(customerId, null);
  const taken = new Map<string, number>();
  const prepaid: object[] = [];
  const lines = withCatalogueAddons(asWritten(items, sales), store.digits, userId).map((item, index) => {
    const line = requestedLine(item, products[index], index, store);
    line.exempt = sales[index]?.timing === 'use';
    let member = 0;
    if (item.use) previewUse(line, item, products[index], customerId, taken);
    else if (!sales[index]) {
      const off = memberOff(percents, products[index].kind === 'retail', toMinorUnits(line.unit.mul(line.quantity).toNumber()), 0);
      if (off > toMinorUnits(line.discount.toNumber())) {
        member = fromMinorUnits(off);
        line.discount = new Decimal(member);
      }
    }
    prepaid[index] = item.use || sales[index] || member ? {
      prepaid_id: item.use?.prepaid_id ?? null, prepaid_group: item.use ? Number(item.use.group) : null,
      prepaid_cover: line.cover?.toNumber() ?? 0, member_discount: member,
    } : {};
    return line;
  });
  const totals = computeTotals(currentMode(store), lines, loadCustomer(customerId), new Decimal(0), store);
  return {
    items: totals.lines.map((line, index) => ({
      product_id: products[index].id,
      product_name: products[index].name,
      quantity: lines[index].quantity,
      unit_price: Number(products[index].price),
      subtotal: line.subtotal,
      discount_amount: line.discount_amount,
      tax_amount: line.tax_amount,
      tax_breakdown: line.tax_breakdown,
      tax_type: line.tax_type,
      total: line.total,
      ...prepaid[index],
    })),
    summary: {
      subtotal: totals.subtotal,
      tax_amount: totals.tax_amount,
      inclusive_tax_amount: totals.inclusive_tax_amount,
      tax_breakdown: totals.tax_breakdown,
      // Salons have no packaging charge; the field stays for the response shape.
      packaging_charge: 0,
      round_off: totals.round_off,
      total: totals.total,
    },
  };
}

/** Inserts the items and takes their stock. Call inside a transaction, then recalculateOrder(). */
export function insertOrderItems(orderId: number | bigint, items: unknown, options: { customerId: unknown; stylistId: unknown; isNewOrder: boolean; agreedPrices?: (number | undefined)[]; userId: string | undefined }): void {
  requireItems(items);
  const db = getDatabase();
  const store = loadStore();
  const order = db.prepare('SELECT tax_snapshot FROM orders WHERE id = ?').get(orderId) as { tax_snapshot: string | null };
  const mode = options.isNewOrder ? currentMode(store) : storedMode(order.tax_snapshot);
  requirePrepaid(items, options.userId);
  const sales = items.map((item) => (item?.sale ? readSale(item, options.customerId) : undefined));
  const products = items.map((item, index) => {
    const sale = sales[index];
    if (sale) return saleProductOf(sale);
    const product = readProduct(item);
    const agreed = options.agreedPrices?.[index];
    return agreed === undefined ? pricedFor(product, item.performed_by_user_id || options.stylistId) : { ...product, price: agreed };
  });
  const priced = withCatalogueAddons(asWritten(items, sales), store.digits, options.userId);
  const lines = priced.map((item, index) => ({ ...requestedLine(item, products[index], index, store), exempt: sales[index]?.timing === 'use' }));
  const totals = computeTotals(mode, lines, loadCustomer(options.customerId), new Decimal(0), store);
  if (options.isNewOrder) db.prepare('UPDATE orders SET tax_snapshot = ? WHERE id = ?').run(totals.tax_snapshot, orderId);

  const insert = db.prepare(`
    INSERT INTO order_items (order_id, product_id, product_name, product_sku, unit_price, quantity,
      subtotal, tax_amount, tax_breakdown, tax_type, discount_amount, total, variant_selection,
      modifier_selection, addons, special_instructions, performed_by_user_id, tax_snapshot, hsn_sac, list_price, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
  `);
  const uses: [number, any][] = [];
  priced.forEach((item, index) => {
    const product = products[index];
    const sale = sales[index];
    const line = totals.lines[index];
    const unitPrice = new Decimal(product.price).toDecimalPlaces(store.digits, Decimal.ROUND_HALF_UP).toNumber();
    const quantity = item.quantity === undefined ? 1 : Number(item.quantity);
    // Taken line by line, so two lines of one product cannot together oversell it.
    if (!takeStock(product.id, quantity, { orderId, userId: options.userId })) throw new OrderInputError(`Insufficient stock for ${product.name}`);
    const { lastInsertRowid } = insert.run(
      orderId, product.id, product.name, product.sku,
      unitPrice, quantity,
      line.subtotal, line.tax_amount, JSON.stringify(line.tax_breakdown), line.tax_type, line.discount_amount, line.total,
      JSON.stringify(item.variant_selection ?? null), JSON.stringify(item.modifier_selection ?? null), JSON.stringify(item.addons ?? null),
      item.special_instructions || null, sale ? null : item.performed_by_user_id || options.stylistId || null, line.tax_snapshot,
      product.hsn_sac ?? null, unitPrice, now(), now(),
    );
    if (sale) createHolding(orderId, Number(lastInsertRowid), options.userId!, sale, item.sale);
    if (item.use) uses.push([Number(lastInsertRowid), item.use]);
  });
  // After the sales, so that what is sold here can be used here.
  for (const [itemId, use] of uses) applyUse(Number(orderId), itemId, use, options.userId!);
}

function billDiscount(order: any, subtotal: Decimal, digits: number): Decimal {
  if (!order.discount_type) return new Decimal(order.discount_amount || 0);
  const value = new Decimal(order.discount_value || 0);
  const discount = order.discount_type === 'percentage' ? subtotal.mul(value).div(100) : value;
  return discount.toDecimalPlaces(digits, Decimal.ROUND_HALF_UP);
}

/** Re-totals an order from its active items and brings an unpaid bill in line. Call inside a transaction. */
export function recalculateOrder(orderId: number | bigint | string): any {
  const db = getDatabase();
  const store = loadStore();
  syncPrepaid(orderId as number);
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
  const mode = storedMode(order.tax_snapshot);
  const rows = db.prepare("SELECT * FROM order_items WHERE order_id = ? AND status != 'cancelled' ORDER BY id").all(orderId) as any[];
  const lines = rows.map((row) => storedLine(row, store));
  const subtotal = lines.reduce((sum, line) => sum.plus(Decimal.max(0, grossOf(line, store.digits).minus(line.paid!))), new Decimal(0));
  const totals = computeTotals(mode, lines, loadCustomer(order.customer_id), billDiscount(order, subtotal, store.digits), store);
  if (totals.discount_amount > 0 && rows.some((row) => saleHolding(row.id)?.kind === 'voucher')) {
    throw new OrderInputError('A ticket that sells a gift voucher takes no bill discount');
  }

  if (mode.mode === 'pack' || mode.mode === 'own') {
    // Document rounding can move a minor unit between lines when one is added or cancelled.
    const update = db.prepare('UPDATE order_items SET tax_amount = ?, tax_breakdown = ?, total = ?, tax_snapshot = ? WHERE id = ?');
    totals.lines.forEach((line, index) => update.run(line.tax_amount, JSON.stringify(line.tax_breakdown), line.total, line.tax_snapshot, rows[index].id));
  }
  const values = [totals.subtotal, totals.tax_amount, JSON.stringify(totals.tax_breakdown), totals.discount_amount, totals.round_off, totals.total, totals.tax_snapshot];
  db.prepare(`UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, discount_amount = ?, round_off = ?, total = ?, tax_snapshot = ?, updated_at = ? WHERE id = ?`)
    .run(...values, now(), orderId);

  const bill = db.prepare('SELECT * FROM bills WHERE order_id = ?').get(orderId) as any;
  if (bill) {
    if (bill.payment_status === 'paid') throw new OrderInputError('This order is already paid', 409);
    const paid = toMinorUnits(bill.paid_amount || 0);
    if (paid > toMinorUnits(totals.total)) throw new OrderInputError('More than the new total has already been paid', 409);
    const balance = Decimal.max(0, new Decimal(totals.total).minus(bill.paid_amount || 0)).toDecimalPlaces(store.digits, Decimal.ROUND_HALF_UP);
    db.prepare(`UPDATE bills SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, discount_amount = ?, round_off = ?, total = ?, tax_snapshot = ?,
        discount_type = ?, discount_value = ?, discount_reason = ?, balance = ?, updated_at = ? WHERE id = ?`)
      .run(...values, order.discount_type, order.discount_value, order.discount_reason, balance.toNumber(), now(), bill.id);
    // What points or a voucher paid must not end up paying for something prepaid.
    for (const method of ['wallet', VOUCHER_METHOD]) refuseBuying({ ...bill, total: totals.total }, method, 0);
    if (paid > 0 && balance.isZero()) {
      db.prepare("UPDATE bills SET payment_status = 'paid', paid_at = ? WHERE id = ?").run(now(), bill.id);
      completeOrder(orderId);
    }
  }
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
}

/** Closes an order whose bill is fully paid. Call inside a transaction. */
export function completeOrder(orderId: number | bigint | string): void {
  const db = getDatabase();
  db.prepare("UPDATE orders SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), orderId);
  db.prepare("UPDATE order_items SET status = 'served', updated_at = ? WHERE order_id = ? AND status IN ('pending', 'in-service')").run(now(), orderId);
  // Once per bill: only paying leads here, and a paid bill can be neither paid nor totalled again.
  const bill = db.prepare("SELECT id FROM bills WHERE order_id = ? AND payment_status = 'paid'").get(orderId) as { id: number } | undefined;
  if (bill) onBillPaid(bill.id);
}

/**
 * Writes a stored line again after its price, discount or cover changed, taxed as the line was sold. Call
 * recalculateOrder() after it.
 */
export function retaxItem(itemId: number, change: { unitPrice?: number; discount?: number; cover?: number }): void {
  const db = getDatabase();
  const store = loadStore();
  const row = db.prepare('SELECT * FROM order_items WHERE id = ?').get(itemId) as any;
  const order = db.prepare('SELECT tax_snapshot, customer_id FROM orders WHERE id = ?').get(row.order_id) as
    { tax_snapshot: string | null; customer_id: string | null };
  const { legacyTax, ...stored } = storedLine(row, store);
  const unitPrice: number = change.unitPrice ?? row.unit_price;
  const discount = change.discount === undefined ? stored.discount : new Decimal(change.discount);
  const cover = change.cover === undefined ? stored.cover! : new Decimal(change.cover);
  const product = db.prepare('SELECT kind, tax_rate, sells FROM products WHERE id = ?').get(row.product_id) as
    { kind: string; tax_rate: number; sells: string | null } | undefined;
  // Without a pack, the rate as sold is what the stored tax lines add up to; an untaxed line has none.
  const soldRate = (legacyTax?.breakdown ?? []).reduce((sum, part) => sum + part.rate, 0);
  const line = computeTotals(storedMode(order.tax_snapshot), [{
    ...stored, unit: stored.unit.minus(row.unit_price).plus(unitPrice), discount, cover, paid: new Decimal(0),
    kind: product?.kind === 'retail' && !product.sells ? 'retail' : 'service', taxRate: soldRate || Number(product?.tax_rate) || 0,
  }], loadCustomer(order.customer_id), new Decimal(0), store).lines[0];

  db.prepare(`UPDATE order_items SET unit_price = ?, subtotal = ?, discount_amount = ?, prepaid_cover = ?, tax_amount = ?,
      tax_breakdown = ?, tax_type = ?, total = ?, updated_at = ? WHERE id = ?`)
    .run(unitPrice, line.subtotal, line.discount_amount, cover.toNumber(), line.tax_amount, JSON.stringify(line.tax_breakdown), line.tax_type,
      line.total, now(), row.id);
}

/** A new unit price for a stored line, taxed as the line was sold. Call recalculateOrder() after it. */
export function repriceItem(orderId: number | string, itemId: number | string, price: unknown): { before: number; after: number } {
  const db = getDatabase();
  const store = loadStore();
  const find = db.prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?');
  let row = find.get(itemId, orderId) as any;
  if (!row) throw new OrderInputError('Item not found in this order', 404);
  if (row.status === 'cancelled') throw new OrderInputError('This item is cancelled', 409);
  if (price === undefined || price === null || price === '') throw new OrderInputError('Price must be zero or more');
  const unitPrice = amount(price, 'Price', store.digits);
  if (saleHolding(row.id)?.kind === 'voucher') throw new OrderInputError('Remove the voucher and sell another value instead');

  const full = storedLine(row, store).unit.minus(row.unit_price).plus(unitPrice).mul(row.quantity);
  // A voucher's part that no longer fits goes back to it.
  if (row.prepaid_group === null && new Decimal(row.prepaid_cover).gt(Decimal.max(0, full.minus(row.discount_amount || 0)))) {
    releaseLine(row.id, null);
    row = find.get(itemId, orderId) as any;
  }
  // A session covers the new price by the rule of its holding.
  const cover: number = row.prepaid_group === null ? row.prepaid_cover : fromMinorUnits(coverOf(
    findHolding(row.prepaid_id)!.tax_at, toMinorUnits(unitPrice.toNumber()) * row.quantity,
    itemUse(row.id).reduce((sum, use) => sum + use.amount, 0)));
  // A member's part is put on again by recalculateOrder().
  const discount = new Decimal(row.discount_amount || 0).minus(row.member_discount || 0);
  if (discount.gt(full.minus(cover))) throw new OrderInputError('The discount on this item is more than the new price');

  retaxItem(row.id, { unitPrice: unitPrice.toNumber(), discount: discount.toNumber(), cover });
  db.prepare('UPDATE order_items SET list_price = COALESCE(list_price, ?), member_discount = 0 WHERE id = ?').run(row.unit_price, row.id);
  return { before: row.unit_price, after: unitPrice.toNumber() };
}

/** Everything taken off a ticket: line discounts, the bill discount and lowered prices. */
function reduction(orderId: number | bigint | string): { off: number; percent: number } {
  const db = getDatabase();
  const store = loadStore();
  const { discount_amount } = db.prepare('SELECT discount_amount FROM orders WHERE id = ?').get(orderId) as { discount_amount: number | null };
  const rows = db.prepare("SELECT * FROM order_items WHERE order_id = ? AND status != 'cancelled'").all(orderId) as any[];
  let list = new Decimal(0);
  let off = new Decimal(discount_amount || 0);
  // Each discount was rounded to a minor unit, so half a unit each is not held against the limit.
  let rounded = discount_amount ? 1 : 0;
  for (const row of rows) {
    const listPrice = new Decimal(row.list_price ?? row.unit_price);
    const addons = addonsPerUnit(parseItemJson(row).addons, store.digits);
    // A price raised above the list price counts as the list value, so that it is not taken for a discount. What
    // prepaid covers or pays is left out, and a member's percent is not held against anyone.
    list = list.plus(Decimal.max(listPrice, row.unit_price).plus(addons).mul(row.quantity))
      .minus(row.prepaid_cover || 0).minus(fromMinorUnits(packagePaid(row)));
    const given = new Decimal(row.discount_amount || 0).minus(row.member_discount || 0);
    off = off.plus(Decimal.max(0, listPrice.minus(row.unit_price)).mul(row.quantity)).plus(given);
    if (!given.isZero()) rounded += 1;
  }
  if (list.isZero()) return { off: off.toNumber(), percent: 0 };
  const slack = new Decimal(rounded).mul(0.5).div(10 ** store.digits);
  const percent = Decimal.min(100, Decimal.max(0, off.minus(slack)).mul(100).div(list)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return { off: off.toNumber(), percent: percent.toNumber() };
}

/** In percent of the list value. */
export const reductionPercent = (orderId: number | bigint | string): number => reduction(orderId).percent;

/** Null when the reduction did not grow past what `userId` may give, else who approved. Throws otherwise. */
export function allowReduction(orderId: number | bigint | string, userId: string, before: number, approval?: Approval): string | null {
  const percent = reductionPercent(orderId);
  return percent > before ? approve(userId, { percent }, approval) : null;
}

/** Whether someone who already gave or approved a discount or price on this ticket may give this much. */
function alreadyAllowed(orderId: number | string, percent: number): boolean {
  const roles = getDatabase().prepare(`SELECT role FROM users WHERE id IN (
      SELECT discount_by FROM orders WHERE id = @orderId UNION SELECT discount_approved_by FROM orders WHERE id = @orderId
      UNION SELECT price_changed_by FROM order_items WHERE order_id = @orderId
      UNION SELECT price_approved_by FROM order_items WHERE order_id = @orderId)`).all({ orderId }) as { role: string }[];
  return roles.some(({ role }) => {
    const limit = discountLimit(role);
    return limit === null || percent <= limit;
  });
}

/** The reason as stored. Only the owner, who answers to nobody, may leave it out. */
export function discountReason(userId: string, value: unknown, needed = true): string | null {
  const reason = typeof value === 'string' ? value.trim().slice(0, 200) : '';
  if (reason) return reason;
  const user = getDatabase().prepare('SELECT role FROM users WHERE id = ?').get(userId) as { role: string } | undefined;
  if (needed && user?.role !== 'owner') throw new OrderInputError('A reason is required');
  return null;
}

/**
 * After a discount was written and totalled, in the same transaction: the limit, then who and why.
 * `before` is reductionPercent() from before the change.
 */
export function recordDiscount(orderId: number | bigint | string, userId: string, before: number, input: { reason: string | null; approval?: Approval }): void {
  const db = getDatabase();
  const approvedBy = allowReduction(orderId, userId, before, input.approval);
  const { off, percent } = reduction(orderId);
  const order = db.prepare('SELECT discount_type, discount_value, discount_approved_by FROM orders WHERE id = ?').get(orderId) as any;
  // An approval still covers a discount that stays as it was.
  const approver = approvedBy ?? (percent === before ? order.discount_approved_by : null);
  db.prepare('UPDATE orders SET discount_reason = ?, discount_by = ?, discount_approved_by = ? WHERE id = ?').run(input.reason, userId, approver, orderId);
  db.prepare('UPDATE bills SET discount_reason = ? WHERE order_id = ?').run(input.reason, orderId);
  audit({
    userId, action: 'discount.set', entity: 'order', entityId: Number(orderId), reason: input.reason, approvedBy,
    amount: off, after: { type: order.discount_type, value: order.discount_value, percent },
  });
}

/** Whole minor units (paise, fils, yen) of the store currency, so amounts compare exactly. */
export function toMinorUnits(value: number): number {
  return new Decimal(value).mul(10 ** loadStore().digits).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

export function fromMinorUnits(units: number): number {
  return new Decimal(units).div(10 ** loadStore().digits).toNumber();
}

/** Tax lines of an order, from its items when it predates orders.tax_breakdown. */
export function orderTaxBreakdown(order: any): string {
  if (order.tax_breakdown) return order.tax_breakdown;
  const items = getDatabase().prepare("SELECT tax_breakdown FROM order_items WHERE order_id = ? AND status != 'cancelled'").all(order.id);
  return JSON.stringify(aggregateTaxBreakdown(items.map((item) => parseItemJson(item).tax_breakdown), loadStore().digits));
}

const tracksStock = (productId: unknown): boolean =>
  !!getDatabase().prepare('SELECT 1 FROM products WHERE id = ? AND track_inventory = 1').get(productId);

interface StockSource {
  orderId: number | bigint | string;
  userId?: string;
}

/** Takes stock of a product that tracks inventory; false when there is too little. */
function takeStock(productId: unknown, quantity: number, source: StockSource): boolean {
  if (!tracksStock(productId)) return true;
  return moveStock({ productId: productId as string, change: -roundQuantity(quantity), reason: 'sale', ...source });
}

/** Puts `quantity` back into the stock of a product that tracks inventory: a line cancelled, or refunded. */
export function returnStock(productId: unknown, quantity: number, source: StockSource & { refundId?: number }): void {
  if (!tracksStock(productId)) return;
  const reason = source.refundId ? 'refund' : 'sale_undone';
  moveStock({ productId: productId as string, change: roundQuantity(quantity), reason, ...source });
}

/** From the Tickets screen: the visit follows. Returns the order as the routes send it. */
export function setItemCancelled(orderId: string, itemId: string, cancelled: boolean, userId: string, approval?: Approval): any {
  return withTxn(() => {
    const updated = markItem(orderId, itemId, cancelled, userId, approval);
    followItem(Number(itemId), cancelled, userId);
    return { ...updated, items: getDatabase().prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId).map(parseItemJson) };
  });
}

/**
 * Cancels or restores one item: its stock, then the totals. A fixed discount grows in percent as lines go, so the
 * limit is checked again. Call inside a transaction.
 */
export function markItem(orderId: number | string, itemId: number | string, cancelled: boolean, userId: string, approval?: Approval): any {
  const db = getDatabase();
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
  if (!order) throw new OrderInputError('Order not found', 404);
  const item = db.prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?').get(itemId, orderId) as any;
  if (!item) throw new OrderInputError('Item not found in this order', 404);
  if (['cancelled', 'completed'].includes(order.status)) throw new OrderInputError(`This order is ${order.status}`, 409);
  const changed = (item.status === 'cancelled') !== cancelled;
  if (changed) {
    if (cancelled) returnStock(item.product_id, item.quantity, { orderId: order.id, userId });
    else if (!takeStock(item.product_id, item.quantity, { orderId: order.id, userId })) throw new OrderInputError(`Insufficient stock for ${item.product_name}`, 409);
  }
  const before = reductionPercent(orderId);
  if (changed && cancelled) cancelLine(item.id, userId);
  if (changed && !cancelled) restoreSale(item.id);
  db.prepare('UPDATE order_items SET status = ?, updated_at = ? WHERE id = ?').run(cancelled ? 'cancelled' : 'pending', now(), itemId);
  const updated = recalculateOrder(orderId);
  const percent = reductionPercent(orderId);
  const approvedBy = percent > before && !alreadyAllowed(orderId, percent) ? approve(userId, { percent }, approval) : null;
  if (changed) {
    const action = cancelled ? 'line.cancelled' : 'line.restored';
    audit({ userId, action, entity: 'order_item', entityId: item.id, amount: item.total, approvedBy });
  }
  return updated;
}

export function sendOrderError(res: any, error: any): void {
  const status = error instanceof OrderInputError ? error.status : 500;
  if (status === 500) console.error('[Orders] Request failed:', error);
  res.status(status).json({ error: error.message, ...error.details });
}
