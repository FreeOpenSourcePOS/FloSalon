import Decimal from 'decimal.js';
import type { CountryPack, TaxRule } from '../tax-packs/types';

/** The category of a product's own rate, for an Indian registered store without a tax pack. */
export const ownRateCategory = (taxType: string, rate: number): string =>
  taxType !== 'none' && rate > 0 ? `gst-${rate}` : 'not_taxed';

/**
 * GST at the rates the products carry, in the shape of a pack, so that discounts, inclusive prices, rounding and
 * snapshots work as they do with one. It is never installed: it is rebuilt from the categories on the lines.
 */
export function ownRatesPack(categoryIds: string[]): CountryPack {
  const rates = [...new Set(categoryIds.filter((id) => id.startsWith('gst-')))].map((id) => id.slice(4));
  const rules = (rate: string): TaxRule[] => {
    const half = new Decimal(rate).div(2).toString();
    const rule = (name: string, value: string, relation: 'interstate' | 'intra_or_unspecified'): TaxRule => ({
      id: `${name.toLowerCase()}-${rate}`, label: name, type: 'percent', categoryIds: [`gst-${rate}`], rate: value,
      conditions: { customerStateRelation: relation },
    });
    return [rule('CGST', half, 'intra_or_unspecified'), rule('SGST', half, 'intra_or_unspecified'), rule('IGST', rate, 'interstate')];
  };
  const none = 'not_taxed';
  return {
    schemaVersion: 1,
    id: 'own-rates',
    publisher: 'local',
    version: '1.0.0',
    country: 'IN',
    jurisdiction: '*',
    currency: 'INR',
    effectiveFrom: '2017-07-01',
    publishedAt: '2026-12-31',
    minFloVersion: '0.2.0',
    taxPoint: 'finalized_at',
    inclusivePricingDefault: false,
    registrationNumberLabel: 'GSTIN',
    categories: [
      ...rates.map((rate) => ({ id: `gst-${rate}`, label: `GST ${rate}%`, ruleIds: rules(rate).map((rule) => rule.id) })),
      { id: none, label: 'Not taxed', ruleIds: [], defaultBehavior: 'exempt' as const },
    ],
    defaultCategories: { product: none, packaging: none, delivery: none, service_charge: none, addon: none },
    unclassifiedCategoryId: none,
    rules: rates.flatMap(rules),
    taxRounding: { scope: 'line', method: 'half_up', decimalPlaces: 2, remainderAllocation: 'largest_remainder' },
    payableRounding: { increment: '1', method: 'half_up' },
  };
}
