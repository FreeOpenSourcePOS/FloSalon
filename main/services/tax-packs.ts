import Decimal from 'decimal.js';
import { app } from 'electron';
import { createHash, verify, type KeyLike } from 'crypto';
import { PREPAID_KINDS, TAX_TIMINGS } from '../../shared/prepaid-types';
import { getDatabase, getSettingValue, now, withTxn } from '../db';
import { getCountryByCode, getCurrencyFractionDigits, resolveTenantCurrency } from '../countries';
import { BUNDLED_COUNTRY_PACKS } from '../tax-packs/bundled';
import { fetchTaxPackCatalog, downloadTaxPack, type FetchLike } from '../tax-packs/catalog';
import { TRUSTED_TAX_PACK_SIGNING_PUBLIC_KEY } from '../tax-packs/trusted-signing-key';
import type { CountryPack, TaxCategory, TaxRule } from '../tax-packs/types';
import { isOfflineMode, OfflineModeError } from './offline-mode';
import { TaxEngine } from './tax-engine';

export type PackOrigin = 'bundled' | 'signed' | 'local';

interface PackRow {
  id: string;
  version: string;
  country: string;
  publisher: string;
  source_type: string;
  origin: PackOrigin;
  pack_json: string;
  digest: string;
  is_active: number;
}

/** What `pack_json` holds for a signed pack: the exact signed bytes and their detached signature. */
interface SignedEnvelope {
  artifact: string;
  signature: string;
}

interface Installed {
  pack: CountryPack;
  origin: PackOrigin;
  isActive: boolean;
}

export interface PackSummary {
  id: string;
  version: string;
  country: string;
  publisher: string;
  source_type: 'official' | 'community';
  origin: PackOrigin;
  registration_label: string;
  inclusive_default: boolean;
  categories: { id: string; label: string; rate: number; kind_default?: ('product' | 'service')[] }[];
  is_active: boolean;
  effective_from: string;
  effective_to: string | null;
  /** The law the pack describes has lapsed; it keeps calculating until replaced. */
  expired: boolean;
  reviewed_at?: string;
  sources?: string[];
  notes?: string;
}

export class TaxPackError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly details?: unknown) {
    super(message);
    this.name = 'TaxPackError';
  }
}

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const sourceType = (pack: CountryPack) => (pack.sourceType === 'community' ? 'community' : 'official');

export function storeCountry(): string {
  return String(getSettingValue('country') || 'IN').toUpperCase();
}

export function isTaxRegistered(): boolean {
  return getSettingValue('tax_registered') === 'true';
}

/** Today in the store's timezone, as YYYY-MM-DD. */
function storeToday(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: getSettingValue('timezone') || 'UTC' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function compareVersions(left: string, right: string): number {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function rowPack(row: PackRow): CountryPack {
  const parsed = JSON.parse(row.pack_json);
  return row.origin === 'signed' ? JSON.parse((parsed as SignedEnvelope).artifact) : parsed;
}

/** The pack that applies to new sales: none once the store has moved to another country. */
export function getActivePack(): CountryPack | null {
  const row = getDatabase()
    .prepare('SELECT * FROM tax_packs WHERE is_active = 1 AND country = ?')
    .get(storeCountry()) as PackRow | undefined;
  if (!row) return null;
  const pack = rowPack(row);
  return pack.effectiveTo && pack.effectiveTo < storeToday() ? replaceExpired(pack) : pack;
}

/** Moves a lapsed pack to its newest version in effect, so new sales don't keep an old rate. Without one it stays. */
function replaceExpired(expired: CountryPack): CountryPack {
  const today = storeToday();
  const next = knownPacks(expired.country)
    .filter(({ pack }) => pack.id === expired.id && inEffect(pack, today) && compareVersions(pack.version, expired.version) > 0)
    .sort((a, b) => compareVersions(b.pack.version, a.pack.version))[0];
  if (!next) return expired;
  try {
    return withTxn(() => {
      const row = installedRow(next.pack.id, next.pack.version);
      assertTrusted(row, TRUSTED_TAX_PACK_SIGNING_PUBLIC_KEY);
      const pack = rowPack(row);
      assertValid(pack);
      setActive(pack, '', false);
      console.log(`[Tax] ${pack.id} ${expired.version} ended on ${expired.effectiveTo}; now using ${pack.version}`);
      return pack;
    });
  } catch (error) {
    console.error('[Tax] Could not replace the expired pack:', (error as Error).message);
    return expired;
  }
}

/** A pack an existing order was priced with. Rows are never deleted, so open orders keep their rules. */
export function getPackVersion(id: string, version: string): CountryPack | null {
  const row = getDatabase()
    .prepare('SELECT * FROM tax_packs WHERE id = ? AND version = ?')
    .get(id, version) as PackRow | undefined;
  if (row) return rowPack(row);
  return BUNDLED_COUNTRY_PACKS.find((pack) => pack.id === id && pack.version === version) ?? null;
}

// ── Validation ──────────────────────────────────────────────────────────────

const BEHAVIORS = ['country_default', 'inclusive', 'exclusive', 'exempt'];
const ROUNDING_METHODS = ['half_up', 'half_even', 'floor', 'ceiling'];
const LINE_KINDS = ['product', 'packaging', 'delivery', 'service_charge', 'addon'] as const;

function containsUnsafeData(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('../') || value.includes('..\\') || /^javascript:/i.test(value);
  if (Array.isArray(value)) return value.some(containsUnsafeData);
  if (value && typeof value === 'object') return Object.values(value).some(containsUnsafeData);
  return false;
}

function boundedDecimal(value: unknown, max: number, allowZero = true): boolean {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new Decimal(value);
    return parsed.isFinite() && !parsed.isNegative() && parsed.lte(max) && (allowZero || parsed.gt(0));
  } catch {
    return false;
  }
}

function calculateSample(pack: CountryPack, category: TaxCategory, behavior: 'inclusive' | 'exclusive', interstate = false) {
  return TaxEngine.calculate({
    pack,
    country: pack.country,
    businessType: 'salon',
    storeStateCode: 'HOME',
    customer: interstate ? { registrationNumber: 'SAMPLE', stateCode: 'AWAY' } : null,
    transactionDate: pack.effectiveFrom,
    lines: [{ lineId: 'sample', kind: 'product', quantity: '1', unitPrice: '10000', taxCategoryId: category.id, taxBehavior: behavior }],
  });
}

function samplesAddUp(pack: CountryPack): boolean {
  for (const category of pack.categories) {
    for (const interstate of [false, true]) {
      const exclusive = calculateSample(pack, category, 'exclusive', interstate);
      if (category.ruleIds.length > 0 && exclusive.lines[0].components.length === 0) return false;
      if (!new Decimal(exclusive.totalBeforePayableRounding).eq(new Decimal(10000).plus(exclusive.taxAmount))) return false;
      const inclusive = calculateSample(pack, category, 'inclusive', interstate);
      if (!new Decimal(inclusive.totalBeforePayableRounding).eq(10000)) return false;
      if (new Decimal(inclusive.lines[0].taxableBase).isNegative()) return false;
    }
  }
  return true;
}

export interface PackCheck {
  id: string;
  passed: boolean;
  message: string;
}

/**
 * Packs made before the app's first release, 0.2.0, name 1.0.0 but run on every release: the ones bundled then
 * and the rates an owner entered by hand. Any other pack must fit the app's version.
 */
const predatesFirstRelease = (pack: CountryPack): boolean =>
  pack.minFloVersion === '1.0.0' &&
  (pack.publisher === 'local' || BUNDLED_COUNTRY_PACKS.some((bundled) => bundled.id === pack.id && bundled.version === pack.version));

/** Everything a pack must satisfy before it may calculate a bill, whatever its origin. */
export function validatePack(pack: CountryPack, country: string): { valid: boolean; checks: PackCheck[] } {
  const checks: PackCheck[] = [];
  const add = (id: string, message: string, test: () => boolean) => {
    let passed = false;
    try {
      passed = test();
    } catch {
      passed = false;
    }
    checks.push({ id, passed, message });
  };
  const categories = Array.isArray(pack?.categories) ? pack.categories : [];
  const rules = Array.isArray(pack?.rules) ? pack.rules : [];
  const categoryIds = new Set(categories.map((category) => category.id));
  const ruleIds = new Set(rules.map((rule) => rule.id));

  add('schema', 'Supported schema version', () => pack.schemaVersion === 1);
  add('identity', 'Valid id, publisher, version and jurisdiction', () =>
    /^[a-z0-9][a-z0-9-]*$/.test(pack.id) && Boolean(pack.publisher && pack.jurisdiction) && /^\d+\.\d+\.\d+$/.test(pack.version));
  add('country', `Pack is for the store's country (${country})`, () => pack.country === country);
  add('dates', 'Valid effective dates', () => {
    const from = Date.parse(pack.effectiveFrom);
    return Number.isFinite(from) && (pack.effectiveTo === undefined || Date.parse(pack.effectiveTo) >= from);
  });
  add('app-version', `Runs on this FloSalon version (needs ${pack?.minFloVersion})`, () =>
    /^\d+\.\d+\.\d+$/.test(pack.minFloVersion) && (predatesFirstRelease(pack) || compareVersions(app.getVersion().replace(/[-+].*$/, ''), pack.minFloVersion) >= 0));
  add('unique-ids', 'Category and rule ids are unique', () =>
    categories.length > 0 && categoryIds.size === categories.length && ruleIds.size === rules.length);
  add('defaults', 'Default categories exist', () =>
    categoryIds.has(pack.unclassifiedCategoryId) &&
    LINE_KINDS.every((kind) => categoryIds.has(pack.defaultCategories[kind])) &&
    Object.entries(pack.defaultCategoriesByProductKind ?? {}).every(
      ([kind, id]) => ['service', 'retail'].includes(kind) && categoryIds.has(id as string)));
  add('references', 'Categories, rules and dependencies resolve both ways', () =>
    categories.every((category) => category.ruleIds.every((id) => rules.find((rule) => rule.id === id)?.categoryIds.includes(category.id))) &&
    rules.every((rule) => rule.categoryIds.every((id) => categoryIds.has(id)) && (rule.baseRuleIds ?? []).every((id) => ruleIds.has(id))));
  add('amounts', 'Rates and amounts are within bounds', () =>
    rules.every((rule) =>
      (rule.type === 'percent' && boundedDecimal(rule.rate, 100)) ||
      (rule.type === 'fixed' && boundedDecimal(rule.amount, 1e9) && ['unit', 'line'].includes(rule.appliesPer ?? '') && !rule.baseRuleIds?.length)));
  add('conditions', 'Tax behaviours and conditions are recognised', () =>
    categories.every((category) => !category.defaultBehavior || BEHAVIORS.includes(category.defaultBehavior)) &&
    rules.every((rule) => Object.entries(rule.conditions ?? {}).every(([key, value]) =>
      (key === 'businessTypes' && Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry)) ||
      (key === 'customerStateRelation' && ['interstate', 'intra_or_unspecified'].includes(value as string)) ||
      (key === 'customerExempt' && typeof value === 'boolean'))));
  add('prepaid', 'Prepaid tax timing is recognised', () =>
    Object.entries(pack.prepaidTax ?? {}).every(([kind, timing]) =>
      (PREPAID_KINDS as readonly string[]).includes(kind) && (TAX_TIMINGS as readonly string[]).includes(timing)));
  add('rounding', 'Rounding policies are complete', () =>
    ['unit', 'line', 'document'].includes(pack.taxRounding.scope) &&
    ROUNDING_METHODS.includes(pack.taxRounding.method) &&
    ROUNDING_METHODS.includes(pack.payableRounding.method) &&
    pack.taxRounding.remainderAllocation === 'largest_remainder' &&
    Number.isInteger(pack.taxRounding.decimalPlaces) && pack.taxRounding.decimalPlaces >= 0 && pack.taxRounding.decimalPlaces <= 6 &&
    boundedDecimal(pack.payableRounding.increment, 1000, false));
  add('currency', 'Currency code is valid', () => /^[A-Z]{3}$/.test(pack.currency));
  add('labels', 'Labels are present', () =>
    Boolean(pack.registrationNumberLabel) && categories.every((category) => Boolean(category.label)) && rules.every((rule) => Boolean(rule.label)));
  add('data-only', 'Holds no unsafe values', () => !containsUnsafeData(pack));
  add('registration-format', 'Registration number format is well formed', () => {
    const format = pack.registrationNumberFormat;
    if (!format) return true;
    new RegExp(format.pattern, 'i');
    // Rejects nested quantifiers like (x+)+, which can hang the matcher.
    return Boolean(format.pattern && format.description) && !/\([^()]*[+*][^()]*\)[+*]/.test(format.pattern);
  });
  add('samples', 'Sample bills add up, including inclusive and interstate ones', () => samplesAddUp(pack));
  return { valid: checks.every((check) => check.passed), checks };
}

function assertValid(pack: CountryPack): void {
  const country = storeCountry();
  if (pack.country !== country) {
    throw new TaxPackError(`This tax pack is for ${pack.country}, but the store is in ${country}`, 409, 'country_mismatch');
  }
  const validation = validatePack(pack, country);
  if (!validation.valid) {
    const failed = validation.checks.filter((check) => !check.passed);
    throw new TaxPackError(`Tax pack failed validation: ${failed.map((check) => check.message).join('; ')}`, 400, 'invalid_pack', failed);
  }
}

export function verifyPackSignature(artifact: string, signature: string, publicKey: KeyLike = TRUSTED_TAX_PACK_SIGNING_PUBLIC_KEY): boolean {
  try {
    const bytes = Buffer.from(signature.trim(), 'base64');
    return bytes.length === 64 && verify(null, Buffer.from(artifact, 'utf8'), publicKey, bytes);
  } catch {
    return false;
  }
}

/** Re-checks where a stored pack came from, so an edited row cannot become active. */
function assertTrusted(row: PackRow, publicKey: KeyLike): void {
  let trusted = false;
  try {
    const pack = rowPack(row);
    const identityMatches = pack.id === row.id && pack.version === row.version && pack.country === row.country && pack.publisher === row.publisher;
    if (row.origin === 'local') {
      trusted = pack.publisher === 'local' && sha256(row.pack_json) === row.digest;
    } else if (row.origin === 'signed') {
      const envelope = JSON.parse(row.pack_json) as SignedEnvelope;
      trusted = pack.publisher !== 'local' && pack.app === 'flosalon' && sha256(envelope.artifact) === row.digest &&
        verifyPackSignature(envelope.artifact, envelope.signature, publicKey);
    } else {
      const bundled = BUNDLED_COUNTRY_PACKS.find((entry) => entry.id === row.id && entry.version === row.version);
      trusted = Boolean(bundled) && JSON.stringify(bundled) === row.pack_json;
    }
    trusted &&= identityMatches;
  } catch {
    trusted = false;
  }
  if (!trusted) throw new TaxPackError('This tax pack is not signed by a trusted publisher or was modified', 400, 'untrusted_pack');
}

// ── Listing ─────────────────────────────────────────────────────────────────

function categoryRate(pack: CountryPack, category: TaxCategory): number {
  if (category.defaultBehavior === 'exempt') return 0;
  const precise: CountryPack = { ...pack, taxRounding: { ...pack.taxRounding, decimalPlaces: 4 } };
  return new Decimal(calculateSample(precise, category, 'exclusive').taxAmount).div(100).toNumber();
}

function summarize({ pack, origin, isActive }: Installed): PackSummary {
  const serviceDefault = pack.defaultCategoriesByProductKind?.service ?? pack.defaultCategories.product;
  const productDefault = pack.defaultCategoriesByProductKind?.retail ?? pack.defaultCategories.product;
  return {
    id: pack.id,
    version: pack.version,
    country: pack.country,
    publisher: pack.publisher,
    source_type: sourceType(pack),
    origin,
    registration_label: pack.registrationNumberLabel,
    inclusive_default: pack.inclusivePricingDefault,
    categories: pack.categories.map((category) => {
      const kinds: ('product' | 'service')[] = [];
      if (category.id === productDefault) kinds.push('product');
      if (category.id === serviceDefault) kinds.push('service');
      return { id: category.id, label: category.label, rate: categoryRate(pack, category), ...(kinds.length ? { kind_default: kinds } : {}) };
    }),
    is_active: isActive,
    effective_from: pack.effectiveFrom,
    effective_to: pack.effectiveTo ?? null,
    expired: Boolean(pack.effectiveTo && pack.effectiveTo < storeToday()),
    ...(pack.reviewedAt ? { reviewed_at: pack.reviewedAt } : {}),
    ...(pack.sources ? { sources: pack.sources } : {}),
    ...(pack.notes ? { notes: pack.notes } : {}),
  };
}

/** Every version known for a country: stored rows win over the bundled copy of the same version. */
function knownPacks(country: string): Installed[] {
  const rows = getDatabase().prepare('SELECT * FROM tax_packs WHERE country = ?').all(country) as PackRow[];
  const known: Installed[] = rows.map((row) => ({ pack: rowPack(row), origin: row.origin, isActive: row.is_active === 1 }));
  for (const pack of BUNDLED_COUNTRY_PACKS) {
    if (pack.country === country && !known.some((entry) => entry.pack.id === pack.id && entry.pack.version === pack.version)) {
      known.push({ pack, origin: 'bundled', isActive: false });
    }
  }
  return known;
}

const inEffect = (pack: CountryPack, today: string) =>
  pack.effectiveFrom <= today && (!pack.effectiveTo || pack.effectiveTo >= today);

export function describeTaxPacks() {
  const country = storeCountry();
  const today = storeToday();
  getActivePack(); // Replaces a pack that has lapsed.
  const known = knownPacks(country);
  const active = known.find((entry) => entry.isActive);
  const newest = new Map<string, Installed>();
  for (const entry of known) {
    if (!inEffect(entry.pack, today)) continue;
    const current = newest.get(entry.pack.id);
    if (!current || compareVersions(entry.pack.version, current.pack.version) > 0) newest.set(entry.pack.id, entry);
  }
  const available = [...newest.values()];
  if (active && !available.includes(active)) available.unshift(active);
  const registered = isTaxRegistered();
  const composition = country === 'IN' && registered && getSettingValue('tax_scheme') === 'composition';
  return {
    country,
    tax_registered: registered,
    composition,
    /** A registered Indian store without a pack is taxed only by the rates on its products. */
    needs_pack: country === 'IN' && registered && !composition && !active,
    active: active ? summarize(active) : null,
    available: available.map(summarize),
    supported_countries: [...new Set(BUNDLED_COUNTRY_PACKS.map((pack) => pack.country))].sort(),
  };
}

// ── Changes ─────────────────────────────────────────────────────────────────

function insertPack(pack: CountryPack, origin: PackOrigin, packJson: string, digest: string): void {
  getDatabase().prepare(`
    INSERT INTO tax_packs (id, version, country, publisher, source_type, origin, pack_json, digest, installed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(pack.id, pack.version, pack.country, pack.publisher, sourceType(pack), origin, packJson, digest, now());
}

function setActive(pack: CountryPack, userId: string, acknowledged: boolean): void {
  const db = getDatabase();
  const timestamp = now();
  db.prepare('UPDATE tax_packs SET is_active = 0 WHERE is_active = 1').run();
  db.prepare(`
    UPDATE tax_packs SET is_active = 1, activated_at = ?,
      acknowledged_at = CASE WHEN ? THEN ? ELSE acknowledged_at END,
      acknowledged_by = CASE WHEN ? THEN ? ELSE acknowledged_by END
    WHERE id = ? AND version = ?
  `).run(timestamp, acknowledged ? 1 : 0, timestamp, acknowledged ? 1 : 0, userId, pack.id, pack.version);
}

/** The stored row of a version, storing the bundled copy first if needed. */
function installedRow(id: string, version: string): PackRow {
  const find = () => getDatabase().prepare('SELECT * FROM tax_packs WHERE id = ? AND version = ?').get(id, version) as PackRow | undefined;
  const row = find();
  if (row) return row;
  const bundled = BUNDLED_COUNTRY_PACKS.find((entry) => entry.id === id && entry.version === version);
  if (!bundled) throw new TaxPackError('Tax pack not found', 404);
  const json = JSON.stringify(bundled);
  insertPack(bundled, 'bundled', json, sha256(json));
  return find()!;
}

export function activatePack(
  input: { id: unknown; version: unknown; acknowledge_disclaimer?: unknown },
  userId: string,
  publicKey: KeyLike = TRUSTED_TAX_PACK_SIGNING_PUBLIC_KEY,
): void {
  const { id, version } = input;
  if (typeof id !== 'string' || typeof version !== 'string') throw new TaxPackError('id and version are required', 400);
  withTxn(() => {
    const row = installedRow(id, version);
    assertTrusted(row, publicKey);
    const pack = rowPack(row);
    assertValid(pack);
    if (!inEffect(pack, storeToday())) {
      throw new TaxPackError('This tax pack is not in effect today', 409, 'not_in_effect');
    }
    const acknowledged = input.acknowledge_disclaimer === true;
    if (sourceType(pack) === 'community' && !acknowledged) {
      throw new TaxPackError('This pack was built from public information and is not officially confirmed. Check its rates, then acknowledge.', 409, 'acknowledgement_required');
    }
    setActive(pack, userId, acknowledged);
  });
}

export function deactivatePack(): void {
  getDatabase().prepare('UPDATE tax_packs SET is_active = 0 WHERE is_active = 1').run();
}

function slugify(label: string, used: Set<string>, fallback: string): string {
  const base = label.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('_') || fallback;
  let candidate = base;
  for (let suffix = 2; used.has(candidate); suffix += 1) candidate = `${base}_${suffix}`;
  used.add(candidate);
  return candidate;
}

export function buildManualPack(body: any, country: string, currency: string): CountryPack {
  const bad = (message: string) => new TaxPackError(message, 400);
  const input = body?.categories;
  if (!Array.isArray(input) || input.length === 0) throw bad('Add at least one tax category');
  if (input.length > 50) throw bad('Too many tax categories');
  if (typeof body.inclusive !== 'boolean') throw bad('Choose whether prices include tax');
  const usedCategoryIds = new Set<string>(['not_taxed']);
  const usedRuleIds = new Set<string>();
  const rules: TaxRule[] = [];
  const categories: TaxCategory[] = input.map((entry: any, index: number) => {
    const label = typeof entry?.label === 'string' ? entry.label.trim() : '';
    if (!label) throw bad(`Category ${index + 1} needs a name`);
    const id = slugify(label, usedCategoryIds, `category_${index + 1}`);
    if (!Array.isArray(entry.components) || entry.components.length === 0) {
      throw bad(`"${label}" needs at least one tax (use 0% if it stays tax-free)`);
    }
    const ruleIds = entry.components.map((component: any, componentIndex: number) => {
      const ruleLabel = typeof component?.label === 'string' && component.label.trim() ? component.label.trim() : label;
      const rate = typeof component?.rate === 'number' || typeof component?.rate === 'string' ? String(component.rate).trim() : '';
      if (!boundedDecimal(rate, 100)) throw bad(`"${ruleLabel}" needs a rate from 0 to 100`);
      const ruleId = slugify(`${id}_${ruleLabel}`, usedRuleIds, `rule_${index + 1}_${componentIndex + 1}`);
      rules.push({ id: ruleId, label: ruleLabel, type: 'percent', categoryIds: [id], rate: new Decimal(rate).toString() });
      return ruleId;
    });
    return { id, label, ruleIds };
  });
  const categoryAt = (index: unknown, name: string): string => {
    const category = Number.isInteger(index) ? categories[index as number] : undefined;
    if (!category) throw bad(`Choose the default category for ${name}`);
    return category.id;
  };
  const service = categoryAt(body.default_service_index, 'services');
  const retail = categoryAt(body.default_product_index, 'products');
  categories.push({ id: 'not_taxed', label: 'Not taxed', ruleIds: [], defaultBehavior: 'exempt' });

  const today = storeToday();
  const profile = getCountryByCode(country);
  const label = typeof body.registration_label === 'string' ? body.registration_label.trim().slice(0, 60) : '';
  return {
    schemaVersion: 1,
    app: 'flosalon',
    id: `manual-${country.toLowerCase()}`,
    publisher: 'local',
    version: `1.0.${Date.now()}`,
    country,
    jurisdiction: '*',
    currency,
    effectiveFrom: today,
    publishedAt: today,
    minFloVersion: '1.0.0',
    taxPoint: 'finalized_at',
    inclusivePricingDefault: body.inclusive,
    registrationNumberLabel: label || profile?.taxIdLabel || 'Tax registration',
    categories,
    defaultCategories: { product: service, packaging: service, delivery: service, service_charge: service, addon: service },
    defaultCategoriesByProductKind: { service, retail },
    unclassifiedCategoryId: service,
    rules,
    taxRounding: { scope: 'line', method: 'half_up', decimalPlaces: 6, remainderAllocation: 'largest_remainder' },
    payableRounding: { increment: currency === 'INR' ? '1' : minorUnit(currency), method: 'half_up' },
  };
}

function minorUnit(currency: string): string {
  const digits = getCurrencyFractionDigits(currency);
  return new Decimal(1).div(new Decimal(10).pow(digits)).toFixed(digits);
}

export function saveManualPack(body: unknown, userId: string): void {
  const country = storeCountry();
  const pack = buildManualPack(body, country, resolveTenantCurrency(getSettingValue('currency'), country));
  assertValid(pack);
  withTxn(() => {
    const json = JSON.stringify(pack);
    insertPack(pack, 'local', json, sha256(json));
    setActive(pack, userId, false);
  });
}

/** Stores a downloaded pack without activating it. */
export function installSignedPack(artifact: string, signature: string, publicKey: KeyLike = TRUSTED_TAX_PACK_SIGNING_PUBLIC_KEY): CountryPack {
  if (!verifyPackSignature(artifact, signature, publicKey)) {
    throw new TaxPackError('Tax pack signature verification failed', 400, 'untrusted_pack');
  }
  const pack = JSON.parse(artifact) as CountryPack;
  if (pack.app !== 'flosalon' || pack.publisher === 'local') {
    throw new TaxPackError('This is not a FloSalon tax pack', 400, 'untrusted_pack');
  }
  assertValid(pack);
  const envelope: SignedEnvelope = { artifact, signature: signature.trim() };
  insertPack(pack, 'signed', JSON.stringify(envelope), sha256(artifact));
  return pack;
}

export async function checkForUpdates(
  fetchImpl: FetchLike = fetch,
  publicKey: KeyLike = TRUSTED_TAX_PACK_SIGNING_PUBLIC_KEY,
): Promise<{ status: 'ok' | 'offline' | 'unavailable'; installed: PackSummary[] }> {
  if (isOfflineMode()) return { status: 'offline', installed: [] };
  const installed: PackSummary[] = [];
  try {
    const country = storeCountry();
    const catalog = await fetchTaxPackCatalog(fetchImpl);
    let failure: unknown;
    for (const entry of catalog.packs) {
      if (entry.country !== country) continue;
      const known = knownPacks(country).filter(({ pack }) => pack.id === entry.id);
      if (known.some(({ pack }) => compareVersions(pack.version, entry.version) >= 0)) continue;
      try {
        const { artifact, signature } = await downloadTaxPack(entry, fetchImpl);
        const declared = JSON.parse(artifact) as CountryPack;
        if (declared.id !== entry.id || declared.version !== entry.version || declared.country !== entry.country) {
          throw new Error('Tax pack does not match its catalog entry');
        }
        const pack = installSignedPack(artifact, signature, publicKey);
        installed.push(summarize({ pack, origin: 'signed', isActive: false }));
      } catch (error) {
        if (error instanceof OfflineModeError) throw error;
        failure = error;
        console.error(`[Tax] Refused tax pack ${entry.id}@${entry.version}:`, error);
      }
    }
    return { status: failure && installed.length === 0 ? 'unavailable' : 'ok', installed };
  } catch (error) {
    if (error instanceof OfflineModeError) return { status: 'offline', installed };
    console.warn('[Tax] Tax pack catalog is unavailable:', (error as Error).message);
    return { status: 'unavailable', installed };
  }
}
