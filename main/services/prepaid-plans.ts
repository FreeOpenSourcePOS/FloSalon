/**
 * What can be sold in advance: package and membership plans, the voucher row, the owner's settings, and how the
 * sale of each is taxed (docs/design/repeat-visits.md 3 to 6).
 */
import { randomUUID } from 'node:crypto';
import {
  COMMISSION_PREPAID, DEFAULT_PREPAID_SETTINGS, PLAN_KINDS, PREPAID_KINDS, TAX_TIMING_FALLBACK, TAX_WHEN_CHOICES, VALID_UNITS,
  type PlanGroup, type PlanKind, type PrepaidKind, type PrepaidPlan, type PrepaidSettings, type PrepaidSettingsAnswer, type TaxTiming,
} from '../../shared/prepaid-types';
import type { CountryPack } from '../tax-packs/types';
import { getAllSettings, getDatabase, now, upsertSettings, withTxn } from '../db';
import { audit, auditChange } from './audit';
import { currentMode, loadStore, OrderInputError, toMinorUnits, fromMinorUnits } from './order-totals';
import { getActivePack } from './tax-packs';

export function prepaidSettings(): PrepaidSettings {
  const saved = getAllSettings();
  const one = <T extends string>(value: string | undefined, choices: readonly T[], fallback: T): T =>
    (choices.includes(value as T) ? value as T : fallback);
  const d = DEFAULT_PREPAID_SETTINGS;
  const days = Number(saved.renewal_reminder_days || NaN);
  return {
    tax_when_package: one(saved.tax_when_package, TAX_WHEN_CHOICES, d.tax_when_package),
    tax_when_membership: one(saved.tax_when_membership, TAX_WHEN_CHOICES, d.tax_when_membership),
    tax_when_voucher: one(saved.tax_when_voucher, TAX_WHEN_CHOICES, d.tax_when_voucher),
    commission_prepaid: one(saved.commission_prepaid, COMMISSION_PREPAID, d.commission_prepaid),
    voucher_valid_months: Number(saved.voucher_valid_months) > 0 ? Number(saved.voucher_valid_months) : null,
    voucher_terms: saved.voucher_terms ?? '',
    renewal_reminder_days: Number.isInteger(days) && days >= 0 ? days : d.renewal_reminder_days,
  };
}

/** What the owner, else the tax pack, else the app says; before the limits of the store's prices. */
export function chosenTiming(kind: PrepaidKind): { timing: TaxTiming; from: 'setting' | 'pack' | 'fallback' } {
  const own = prepaidSettings()[`tax_when_${kind}`];
  if (own !== 'pack') return { timing: own, from: 'setting' };
  const packed = getActivePack()?.prepaidTax?.[kind];
  return packed ? { timing: packed, from: 'pack' } : { timing: TAX_TIMING_FALLBACK[kind], from: 'fallback' };
}

export interface ServiceRow {
  id: string;
  name: string;
  price: number;
  tax_type: string | null;
  tax_rate: number | null;
  tax_category_id: string | null;
  hsn_sac: string | null;
}

/** Also the deleted ones: a plan or a holding may still name them. */
export function serviceRows(ids: string[]): ServiceRow[] {
  const find = getDatabase().prepare('SELECT id, name, price, tax_type, tax_rate, tax_category_id, hsn_sac FROM products WHERE id = ?');
  return ids.flatMap((id) => (find.get(id) as ServiceRow | undefined) ?? []);
}

const activeServices = () => getDatabase().prepare(`SELECT id, name, price, tax_type, tax_rate, tax_category_id, hsn_sac FROM products
  WHERE kind = 'service' AND is_active = 1 AND deleted_at IS NULL ORDER BY sort_order, name, id`).all() as ServiceRow[];

const packCategory = (pack: CountryPack, id: string | null) =>
  pack.categories.find((category) => category.id === id)
  ?? pack.categories.find((category) => category.id === (pack.defaultCategoriesByProductKind?.service ?? pack.defaultCategories.product));

/** How a service is taxed now, and whether its price already contains the tax. */
function taxOf(service: ServiceRow | undefined): { category: string | null; type: string; rate: number; included: boolean } {
  const mode = currentMode(loadStore());
  const untaxed = mode.mode === 'unregistered' || mode.mode === 'composition';
  const type = service?.tax_type || 'none';
  if (mode.mode === 'pack') {
    const category = packCategory(mode.pack, service?.tax_category_id ?? null);
    const usual = category?.defaultBehavior && category.defaultBehavior !== 'country_default'
      ? category.defaultBehavior : mode.pack.inclusivePricingDefault ? 'inclusive' : 'exclusive';
    const behavior = usual === 'exempt' || (type !== 'inclusive' && type !== 'exclusive') ? usual : type;
    return { category: category?.id ?? null, type: behavior === 'exempt' ? 'none' : behavior, rate: 0, included: behavior !== 'exclusive' };
  }
  const rate = type === 'none' ? 0 : Number(service?.tax_rate) || 0;
  return { category: service?.tax_category_id ?? null, type, rate, included: untaxed || type !== 'exclusive' || rate === 0 };
}

const taxKey = (service: ServiceRow) => {
  const { category, type, rate } = taxOf(service);
  return `${category}|${type}|${rate}`;
};

export const mixedTax = (services: ServiceRow[]): boolean => new Set(services.map(taxKey)).size > 1;

/** What the sale line of a plan or voucher is taxed as: like the first of its services, else like the salon's first one. */
export function saleTaxFields(services: ServiceRow[]) {
  const service = services[0] ?? activeServices()[0];
  const tax = taxOf(service);
  return {
    tax_category_id: tax.category, tax_type: tax.type, tax_rate: tax.rate,
    hsn_sac: new Set(services.map((row) => row.hsn_sac)).size === 1 ? services[0].hsn_sac : null,
  };
}

/**
 * The timing of a new sale. A package or membership may be taxed when used, and a voucher when sold, only where the
 * prices include tax; otherwise the client would owe tax on top. A membership worth more than its sessions is
 * taxed when sold, as the rest would never be taxed.
 */
export function saleTiming(kind: PrepaidKind, services: ServiceRow[], hasRest = false): TaxTiming {
  const { timing } = chosenTiming(kind);
  const included = (services.length ? services : activeServices().slice(0, 1)).every((service) => taxOf(service).included);
  if (kind === 'voucher') return timing === 'sale' && included ? 'sale' : 'use';
  if (kind === 'membership' && hasRest) return 'sale';
  return timing === 'use' && included ? 'use' : 'sale';
}

export function settingsAnswer(): PrepaidSettingsAnswer {
  const services = activeServices();
  return {
    settings: prepaidSettings(),
    tax: Object.fromEntries(PREPAID_KINDS.map((kind) => [kind, { timing: saleTiming(kind, services), from: chosenTiming(kind).from }])) as
      PrepaidSettingsAnswer['tax'],
    pack_checked: !!getActivePack()?.prepaidTax,
  };
}

const invalid = (message: string): never => { throw new OrderInputError(message); };

const whole = (value: unknown, min: number, max: number, message: string): number =>
  (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : invalid(message));

export function saveSettings(userId: string, body: any): PrepaidSettingsAnswer {
  const input = (body ?? {}) as Partial<Record<keyof PrepaidSettings, unknown>>;
  const save: Record<string, string> = {};
  for (const kind of PREPAID_KINDS) {
    const key = `tax_when_${kind}` as const;
    if (input[key] === undefined) continue;
    if (!(TAX_WHEN_CHOICES as readonly unknown[]).includes(input[key])) invalid('Choose when tax is charged');
    save[key] = input[key] as string;
    const needsIncluded = kind === 'voucher' ? input[key] === 'sale' : input[key] === 'use';
    if (needsIncluded && !activeServices().every((service) => taxOf(service).included)) {
      invalid('This needs prices that include tax');
    }
  }
  if (input.commission_prepaid !== undefined) {
    if (!(COMMISSION_PREPAID as readonly unknown[]).includes(input.commission_prepaid)) invalid('Choose what commission is counted on');
    save.commission_prepaid = input.commission_prepaid as string;
  }
  if (input.voucher_valid_months !== undefined) {
    save.voucher_valid_months = input.voucher_valid_months === null ? ''
      : String(whole(input.voucher_valid_months, 1, 120, 'Enter 1 to 120 months, or leave it empty'));
  }
  if (input.voucher_terms !== undefined) {
    if (typeof input.voucher_terms !== 'string' || input.voucher_terms.length > 300) invalid('Use at most 300 characters');
    save.voucher_terms = (input.voucher_terms as string).trim();
  }
  if (input.renewal_reminder_days !== undefined) {
    save.renewal_reminder_days = String(whole(input.renewal_reminder_days, 0, 365, 'Enter 0 to 365 days'));
  }
  return withTxn(() => {
    const before = prepaidSettings();
    upsertSettings(save);
    auditChange({ userId, action: 'prepaid.tax_changed', entity: 'settings' }, { ...before }, { ...prepaidSettings() });
    return settingsAnswer();
  });
}

// ── Plans ───────────────────────────────────────────────────────────────────

const planRow = (row: any): PrepaidPlan => ({ ...row, groups: JSON.parse(row.groups), is_active: !!row.is_active });

export function getPlan(id: unknown): PrepaidPlan {
  const row = getDatabase().prepare('SELECT * FROM prepaid_plans WHERE id = ?').get(String(id ?? ''));
  if (!row) throw new OrderInputError('Plan not found', 404);
  return planRow(row);
}

export function listPlans(kind: unknown): PrepaidPlan[] {
  const rows = getDatabase().prepare('SELECT * FROM prepaid_plans ORDER BY name, id').all() as any[];
  return rows.filter((row) => !(PLAN_KINDS as readonly unknown[]).includes(kind) || row.kind === kind).map(planRow);
}

const VOUCHER_PRODUCT = 'prepaid-voucher';

/** The one hidden catalogue row every voucher sale is a line of; made the first time it is needed. */
export function voucherProductId(): string {
  getDatabase().prepare(`INSERT INTO products (id, name, price, kind, sells, is_active, created_at, updated_at)
    VALUES (?, 'Gift voucher', 0, 'retail', 'voucher', 1, ?, ?) ON CONFLICT(id) DO UPDATE SET deleted_at = NULL`)
    .run(VOUCHER_PRODUCT, now(), now());
  return VOUCHER_PRODUCT;
}

function readGroups(input: unknown): PlanGroup[] {
  if (!Array.isArray(input) || input.length > 20) invalid('Check the included services');
  const known = new Set(activeServices().map((service) => service.id));
  return (input as any[]).map((group) => {
    const ids: unknown = group?.service_ids;
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || ids.some((id) => !known.has(id as string))) {
      invalid('Choose services from your list');
    }
    return { service_ids: ids as string[], sessions: whole(group.sessions, 1, 1000, 'Sessions are a whole number from 1 to 1000') };
  });
}

function readPlan(body: any) {
  const kind = body?.kind as PlanKind;
  if (!PLAN_KINDS.includes(kind)) invalid('Choose a package or a membership');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 80) invalid('A name of up to 80 characters is required');
  const price = Number(body.price);
  if (typeof body.price !== 'number' || !Number.isFinite(price) || price < 0) invalid('Price must be zero or more');
  const endless = (body.valid_count ?? null) === null && (body.valid_unit ?? null) === null;
  if (!endless && !VALID_UNITS.includes(body.valid_unit)) invalid('Choose days or months');
  const valid_count = endless ? null : whole(body.valid_count, 1, 3650, 'Enter how many days or months');
  const groups = readGroups(body.groups ?? []);
  const percent = (value: unknown) => {
    const given = value === undefined ? 0 : value;
    return typeof given === 'number' && given >= 0 && given <= 100 ? given : invalid('A percent is from 0 to 100');
  };
  const services_percent = kind === 'membership' ? percent(body.services_percent) : 0;
  const products_percent = kind === 'membership' ? percent(body.products_percent) : 0;
  if (!groups.length && (kind === 'package' || !(services_percent || products_percent))) {
    invalid(kind === 'package' ? 'Add the sessions this package gives' : 'Add sessions or a percent off');
  }
  return {
    kind, name, price: fromMinorUnits(toMinorUnits(price)), valid_count, valid_unit: endless ? null : body.valid_unit as string,
    groups, services_percent, products_percent, is_active: body.is_active === false ? 0 : 1,
  };
}

/** A plan as the activity log keeps it, in words. */
function logged(plan: PrepaidPlan) {
  const names = (ids: string[]) => serviceRows(ids).map((row) => row.name).join(', ');
  return {
    name: plan.name, price: plan.price,
    valid_days: plan.valid_unit === 'day' ? plan.valid_count : null,
    valid_months: plan.valid_unit === 'month' ? plan.valid_count : null,
    includes: plan.groups.map((group) => `${group.sessions} × ${names(group.service_ids)}`).join('; '),
    services_percent: plan.services_percent, products_percent: plan.products_percent, is_active: plan.is_active,
  };
}

export function savePlan(userId: string, body: any, id?: string): PrepaidPlan {
  return withTxn(() => {
    const db = getDatabase();
    const before = id === undefined ? null : getPlan(id);
    const plan = readPlan(body);
    if (before && before.kind !== plan.kind) invalid('A plan cannot change its kind');
    const services = serviceRows(plan.groups.flatMap((group) => group.service_ids));
    if (plan.kind === 'package' && chosenTiming('package').timing === 'sale' && mixedTax(services)) {
      throw new OrderInputError('These services are taxed differently. Make two packages.', 400, { code: 'mixed_tax' });
    }
    const planId = before?.id ?? randomUUID();
    const productId = before?.product_id ?? randomUUID();
    db.prepare(`INSERT INTO products (id, name, price, kind, sells, is_active, created_at, updated_at) VALUES (?, ?, ?, 'retail', ?, 1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, price = excluded.price, deleted_at = NULL, updated_at = excluded.updated_at`)
      .run(productId, plan.name, plan.price, plan.kind, now(), now());
    db.prepare(`INSERT INTO prepaid_plans (id, kind, product_id, name, price, valid_count, valid_unit, groups, services_percent,
        products_percent, is_active, created_at, updated_at)
      VALUES (@id, @kind, @product_id, @name, @price, @valid_count, @valid_unit, @groups, @services_percent, @products_percent,
        @is_active, @at, @at)
      ON CONFLICT(id) DO UPDATE SET name = @name, price = @price, valid_count = @valid_count, valid_unit = @valid_unit, groups = @groups,
        services_percent = @services_percent, products_percent = @products_percent, is_active = @is_active, updated_at = @at`)
      .run({ ...plan, id: planId, product_id: productId, groups: JSON.stringify(plan.groups), at: now() });
    const saved = getPlan(planId);
    const entry = { userId, action: 'plan.saved' as const, entity: 'prepaid_plan', entityId: planId };
    if (before) auditChange(entry, logged(before), logged(saved), saved.name);
    else audit({ ...entry, amount: saved.price, after: logged(saved) });
    return saved;
  });
}
