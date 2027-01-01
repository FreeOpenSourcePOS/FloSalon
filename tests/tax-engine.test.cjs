const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TaxEngine } = require('../dist/main/services/tax-engine');
const { validatePack } = require('../dist/main/services/tax-packs');
const { BUNDLED_COUNTRY_PACKS } = require('../dist/main/tax-packs/bundled');

const find = (country, version = '1.0.0') => BUNDLED_COUNTRY_PACKS.find((pack) => pack.country === country && pack.version === version);

function run(pack, line, extra = {}) {
  return TaxEngine.calculate({
    pack, currency: pack.currency, country: pack.country, businessType: 'salon', transactionDate: pack.effectiveFrom,
    lines: [{ lineId: 'a', kind: 'product', productKind: 'service', quantity: '1', unitPrice: '1000', ...line }], ...extra,
  });
}

// Tax on 1000: [service exclusive, service inclusive, retail exclusive, retail inclusive]
const VECTORS = {
  'AR@1.0.0': [210, 173.55, 210, 173.55], 'AU@1.0.0': [100, 90.91, 100, 90.91], 'BE@1.0.0': [210, 173.55, 210, 173.55],
  'CH@1.0.0': [81, 74.93, 81, 74.93], 'CM@1.0.0': [193, 161, 193, 161], 'CO@1.0.0': [190, 160, 190, 160],
  'DE@1.0.0': [190, 159.66, 190, 159.66], 'DK@1.0.0': [250, 200, 250, 200], 'DZ@1.0.0': [190, 159.66, 190, 159.66],
  'EG@1.0.0': [140, 122.81, 140, 122.81], 'FR@1.0.0': [200, 166.67, 200, 166.67], 'GB@1.0.0': [200, 166.67, 200, 166.67],
  'GH@1.0.0': [200, 166.67, 200, 166.67], 'HK@1.0.0': [0, 0, 0, 0], 'ID@1.0.0': [110, 99, 110, 99],
  'IN@1.0.0': [50, 47.62, 180, 152.54], 'IN@1.1.0': [50, 47.62, 180, 152.54], 'IN@1.2.0': [50, 47.62, 180, 152.54], 'IT@1.0.0': [220, 180.33, 220, 180.33], 'JP@1.0.0': [100, 91, 100, 91],
  'KE@1.0.0': [160, 137.93, 160, 137.93], 'MA@1.0.0': [200, 166.67, 200, 166.67], 'MX@1.0.0': [160, 137.93, 160, 137.93],
  'NL@1.0.0': [90, 82.57, 210, 173.55], 'NP@1.0.0': [130, 115.04, 130, 115.04], 'NZ@1.0.0': [150, 130.43, 150, 130.43],
  'PH@1.0.0': [120, 107.14, 120, 107.14], 'PK@1.0.0': [50, 48, 180, 153], 'SA@1.0.0': [150, 130.43, 150, 130.43],
  'SG@1.0.0': [90, 82.57, 90, 82.57], 'TH@1.0.0': [70, 65.42, 70, 65.42], 'TR@1.0.0': [200, 166.67, 200, 166.67],
  'UG@1.0.0': [180, 153, 180, 153], 'US@1.0.0': [0, 0, 0, 0], 'UZ@1.0.0': [120, 107.14, 120, 107.14],
  'VN@1.0.0': [80, 74, 80, 74], 'VN@1.1.0': [100, 91, 100, 91], 'YE@1.0.0': [50, 48, 50, 48], 'ZA@1.0.0': [150, 130.43, 150, 130.43],
};

test('every bundled pack has a vector, passes validation and claims no signature', () => {
  assert.deepEqual(BUNDLED_COUNTRY_PACKS.map((pack) => `${pack.country}@${pack.version}`).sort(), Object.keys(VECTORS).sort());
  for (const pack of BUNDLED_COUNTRY_PACKS) {
    const result = validatePack(pack, pack.country);
    assert.deepEqual(result.checks.filter((check) => !check.passed), [], pack.id);
    assert.ok(pack.sources.length && pack.reviewedAt && pack.notes);
    assert.ok(!('signature' in pack));
  }
});

for (const [key, expected] of Object.entries(VECTORS)) {
  test(`${key}: services and retail, exclusive and inclusive`, () => {
    const pack = find(...key.split('@'));
    const cases = [['service', 'exclusive'], ['service', 'inclusive'], ['retail', 'exclusive'], ['retail', 'inclusive']];
    cases.forEach(([productKind, taxBehavior], index) => {
      const result = run(pack, { productKind, taxBehavior });
      assert.equal(Number(result.taxAmount), expected[index], `${productKind} ${taxBehavior}`);
      const before = Number(result.totalBeforePayableRounding);
      assert.equal(before, taxBehavior === 'inclusive' ? 1000 : 1000 + expected[index]);
      if (taxBehavior === 'inclusive') assert.equal(Math.round((Number(result.lines[0].taxableBase) + expected[index]) * 100), 100000);
    });
  });
}

test('India: CGST and SGST inside the state, IGST for a registered customer elsewhere', () => {
  const lines = (customer) => run(find('IN'), { productKind: 'retail', taxBehavior: 'exclusive' }, { storeStateCode: '29', customer })
    .lines[0].components.map((part) => [part.label, Number(part.amount)]);
  const split = [['CGST', 90], ['SGST', 90]];
  assert.deepEqual(lines(null), split);
  assert.deepEqual(lines({ registrationNumber: '29ABCDE1234F1Z5', stateCode: '29' }), split);
  assert.deepEqual(lines({ stateCode: '27' }), split); // no GSTIN
  assert.deepEqual(lines({ registrationNumber: '27ABCDE1234F1Z5', stateCode: '27' }), [['IGST', 180]]);
});

test('Not taxed, a chosen category, and document rounding', () => {
  assert.equal(Number(run(find('IN'), { taxCategoryId: 'not_taxed' }).taxAmount), 0);
  assert.equal(Number(run(find('NL'), { taxCategoryId: 'standard', taxBehavior: 'exclusive' }).taxAmount), 210);
  const three = TaxEngine.calculate({
    pack: find('GB'), currency: 'GBP', country: 'GB', transactionDate: '2026-06-01',
    lines: [1, 2, 3].map((id) => ({ lineId: String(id), kind: 'product', quantity: '1', unitPrice: '0.02', taxBehavior: 'exclusive' })),
  });
  assert.equal(three.taxAmount, '0.01'); // 0.012, not 3 × 0.00
});

test('a pack used in another currency rounds to that currency', () => {
  const kwd = run(find('IN'), { unitPrice: '1.255', taxBehavior: 'exclusive' }, { currency: 'KWD' });
  assert.equal(Number(kwd.payableTotal), Number(kwd.totalBeforePayableRounding));
  assert.equal(Number(kwd.payableTotal), 1.317); // CGST and SGST are 0.031 each
});
