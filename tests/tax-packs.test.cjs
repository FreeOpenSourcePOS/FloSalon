const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startApp } = require('./helpers/app.cjs');
const packs = require('../dist/main/services/tax-packs');
const { BUNDLED_COUNTRY_PACKS } = require('../dist/main/tax-packs/bundled');
const { TAX_PACK_CATALOG_URL } = require('../dist/main/tax-packs/catalog');

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const signed = (text) => crypto.sign(null, Buffer.from(text), privateKey).toString('base64');
const bundled = (country, version = '1.0.0') => BUNDLED_COUNTRY_PACKS.find((pack) => pack.country === country && pack.version === version);
const india = (change = {}) => JSON.stringify({ ...bundled('IN'), minFloVersion: '0.2.0', version: '1.0.1', ...change });

let app;
before(async () => { app = await startApp(); });
after(() => app.close());

const ok = (res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body; };
const set = (values) => app.db.upsertSettings(values);
const store = (country, currency) => set({ country, currency, tax_registered: 'true', offline_mode: 'false' });
const activate = (country, version = '1.0.0', extra = {}) =>
  app.call('POST', '/tax-packs/activate', { id: `salon-${country.toLowerCase()}`, version, ...extra });
const product = async (fields) => ok(await app.call('POST', '/products', { name: 'Item', price: 1000, ...fields })).product;
const order = async (items, extra) => ok(await app.call('POST', '/orders', { items, ...extra })).order;
const preview = async (items, extra) => ok(await app.call('POST', '/tax/preview', { items, ...extra })).summary;

test('lists packs for the store and activates one', async () => {
  const before = ok(await app.call('GET', '/tax-packs'));
  assert.equal(before.country, 'IN');
  assert.equal(before.active, null);
  assert.deepEqual(before.available.map((pack) => pack.id), ['salon-in']);
  assert.ok(before.supported_countries.includes('FR') && !before.supported_countries.includes('BR'));
  const summary = before.available[0];
  assert.deepEqual([summary.source_type, summary.origin, summary.registration_label, summary.inclusive_default, summary.is_active],
    ['official', 'bundled', 'GSTIN', false, false]);
  assert.deepEqual(summary.categories.map((entry) => [entry.id, entry.rate, entry.kind_default]), [
    ['salon_services', 5, ['service']], ['cosmetics', 18, ['product']], ['shampoo_oil', 5, undefined], ['not_taxed', 0, undefined]]);
  const active = ok(await activate('IN')).active;
  assert.ok(active.is_active && active.id === 'salon-in');
  assert.equal(ok(await app.call('POST', '/tax-packs/deactivate')).active, null);
});

test('activation rules: country, dates, disclaimer, unknown packs and permission', async () => {
  const wrong = await activate('FR');
  assert.deepEqual([wrong.status, wrong.body.code], [409, 'country_mismatch']);
  assert.equal((await activate('IN', '9.9.9')).status, 404);
  assert.equal((await app.call('POST', '/tax-packs/activate', {})).status, 400);
  store('BE', 'EUR');
  const community = await activate('BE');
  assert.deepEqual([community.status, community.body.code], [409, 'acknowledgement_required']);
  assert.equal(ok(await activate('BE', '1.0.0', { acknowledge_disclaimer: true })).active.id, 'salon-be');
  const row = app.db.getDatabase().prepare("SELECT acknowledged_at, acknowledged_by FROM tax_packs WHERE id = 'salon-be'").get();
  assert.ok(row.acknowledged_at && row.acknowledged_by);
  store('VN', 'VND');
  const today = new Date().toISOString().slice(0, 10);
  const lapsed = today > '2026-12-31' ? '1.0.0' : '1.1.0';
  if (!['2026-12-31', '2027-01-01'].includes(today)) {
    const outside = await activate('VN', lapsed, { acknowledge_disclaimer: true });
    assert.deepEqual([outside.status, outside.body.code], [409, 'not_in_effect']);
  }
  store('IN', 'INR');
  assert.equal((await app.call('POST', '/tax-packs/deactivate', {}, 'not-a-token')).status, 401);
});

test('staff without the permission cannot read or change packs, or cancel items', async () => {
  store('IN', 'INR');
  ok(await app.call('POST', '/staff', { name: 'Ravi', phone: '9123456780', password: 'ravi-pass', role: 'stylist' }));
  const login = ok(await app.call('POST', '/auth/login', { identifier: '9123456780', login: '9123456780', phone: '9123456780', password: 'ravi-pass' }, 'none'));
  const as = login.access_token;
  assert.equal((await app.call('GET', '/tax-packs', undefined, as)).status, 403);
  for (const [method, path] of [['POST', '/activate'], ['POST', '/deactivate'], ['PUT', '/manual'], ['POST', '/check-updates']]) {
    assert.equal((await app.call(method, `/tax-packs${path}`, {}, as)).status, 403, path);
  }
  const p = await product({});
  const o = await order([{ product_id: p.id }]);
  const item = o.items[0].id;
  assert.equal((await app.call('PATCH', `/orders/${o.id}/items/${item}/cancel`, {}, as)).status, 403);
  assert.equal((await app.call('PATCH', `/order-items/${o.id}/items/${item}/cancel`, {}, as)).status, 403);
  assert.equal(ok(await app.call('PATCH', `/orders/${o.id}/items/${item}/cancel`)).order.total, 0);
  assert.equal((await app.call('PATCH', `/order-items/${item}/status`, { status: 'pending' }, as)).status, 404); // Not their ticket.
  assert.equal((await app.call('PATCH', `/order-items/${item}/status`, { status: 'pending' })).status, 409);
});

test('changing country stops the pack, and changing back resumes it', async () => {
  store('IN', 'INR');
  ok(await activate('IN'));
  const p = await product({});
  assert.equal((await preview([{ product_id: p.id }])).tax_amount, 50);
  store('GB', 'GBP');
  assert.equal(ok(await app.call('GET', '/tax-packs')).active, null);
  assert.equal((await preview([{ product_id: p.id }])).tax_amount, 0);
  store('IN', 'INR');
  assert.equal((await preview([{ product_id: p.id }])).tax_amount, 50);
});

test('an unregistered store with a pack charges no tax', async () => {
  store('IN', 'INR');
  ok(await activate('IN'));
  const p = await product({ tax_type: 'exclusive', tax_rate: 18 });
  set({ tax_registered: 'false' });
  const open = await order([{ product_id: p.id }]);
  assert.deepEqual([open.tax_amount, open.total], [0, 1000]);
  set({ tax_registered: 'true' });
  const more = ok(await app.call('POST', `/orders/${open.id}/items`, { items: [{ product_id: p.id }] })).order;
  assert.deepEqual([more.tax_amount, more.total], [0, 2000]); // keeps the rules it started with
});

test('orders with a pack: snapshots, preview agreement, cancel, restore and discount', async () => {
  store('IN', 'INR');
  ok(await activate('IN'));
  const cut = await product({ price: 999.5 });
  const serum = await product({ price: 333.33, kind: 'retail', tax_type: 'inclusive' });
  const shampoo = await product({ price: 210, kind: 'retail', tax_category_id: 'shampoo_oil', tax_type: 'inclusive' });
  const candle = await product({ price: 50, kind: 'retail', tax_category_id: 'not_taxed', tax_type: 'exclusive' });
  const a = { product_id: cut.id, quantity: 1, addons: [{ price: 100 }] };
  const b = [serum, shampoo, candle].map((entry) => ({ product_id: entry.id, quantity: 1 }));
  const same = (row, summary) => {
    for (const key of ['subtotal', 'tax_amount', 'round_off', 'total']) assert.equal(row[key], summary[key], key);
    assert.deepEqual(JSON.parse(row.tax_breakdown), summary.tax_breakdown);
  };
  const created = await order([a]);
  same(created, await preview([a]));
  assert.equal(created.tax_amount, 54.98); // 5% of 1099.50 is 54.975: 27.49 + 27.49
  const snapshot = JSON.parse(created.tax_snapshot);
  assert.deepEqual([snapshot.mode, snapshot.packId, snapshot.packVersion], ['pack', 'salon-in', '1.0.0']);
  const added = ok(await app.call('POST', `/orders/${created.id}/items`, { items: b })).order;
  same(added, await preview([a, ...b]));
  assert.deepEqual(added.items.map((item) => item.tax_type), ['exclusive', 'inclusive', 'inclusive', 'none']);
  assert.equal(added.items[2].tax_amount, 10);
  assert.ok(added.items.every((item) => item.tax_snapshot));
  const serumLine = added.items[1].id;
  same(ok(await app.call('PATCH', `/orders/${created.id}/items/${serumLine}/cancel`)).order, await preview([a, b[1], b[2]]));
  same(ok(await app.call('PATCH', `/orders/${created.id}/items/${serumLine}/restore`)).order, await preview([a, ...b]));

  const bill = ok(await app.call('POST', '/bills/generate', { order_id: created.id })).bill;
  assert.equal(bill.tax_snapshot, added.tax_snapshot && ok(await app.call('GET', `/orders/${created.id}`)).order.tax_snapshot);
  const half = ok(await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'percentage', value: 50 })).bill;
  assert.equal(half.subtotal, bill.subtotal);
  assert.ok(Math.abs(half.tax_amount - bill.tax_amount / 2) <= 0.03, `${half.tax_amount} vs ${bill.tax_amount}`);
  const taxed = ok(await app.call('GET', `/orders/${created.id}`)).order.items.reduce((total, item) => total + item.tax_amount, 0);
  assert.ok(Math.abs(taxed - half.tax_amount) < 1e-9, `item taxes ${taxed} vs ${half.tax_amount}`);
  const sum = JSON.parse(half.tax_breakdown).reduce((total, line) => total + line.amount, 0);
  assert.ok(Math.abs(sum - half.tax_amount) < 1e-9);
  const free = ok(await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'fixed', value: 99999 })).bill;
  assert.deepEqual([free.discount_amount, free.tax_amount, free.total], [bill.subtotal, 0, 0]);
  assert.equal(ok(await app.call('POST', `/bills/${bill.id}/applyDiscount`, { type: 'fixed', value: 0 })).bill.total, bill.total);
});

test('an open order keeps its pack after another becomes active', async () => {
  store('IN', 'INR');
  ok(await activate('IN'));
  const p = await product({});
  const open = await order([{ product_id: p.id }]);
  ok(await app.call('PUT', '/tax-packs/manual', { inclusive: false, categories: [{ label: 'GST', components: [{ label: 'GST', rate: 10 }] }], default_service_index: 0, default_product_index: 0 }));
  assert.equal((await preview([{ product_id: p.id }])).tax_amount, 100);
  const more = ok(await app.call('POST', `/orders/${open.id}/items`, { items: [{ product_id: p.id }] })).order;
  assert.equal(more.tax_amount, 100); // 2 × 50, still 5%
  ok(await activate('IN'));
});

test('zero and three decimal currencies with a pack', async () => {
  store('JP', 'JPY');
  ok(await activate('JP'));
  const yen = await product({ price: 333, tax_type: 'exclusive' });
  const jp = await order([{ product_id: yen.id }]);
  assert.deepEqual([jp.tax_amount, jp.round_off, jp.total], [33, 0, 366]);
  store('KW', 'KWD');
  ok(await app.call('PUT', '/tax-packs/manual', { inclusive: false, categories: [{ label: 'VAT', components: [{ label: 'VAT', rate: '5' }] }], default_service_index: 0, default_product_index: 0 }));
  const dinar = await product({ price: 1.255 });
  const kw = await order([{ product_id: dinar.id }]);
  assert.deepEqual([kw.tax_amount, kw.round_off, kw.total], [0.063, 0, 1.318]);
});

test('manual setup: several taxes, defaults per kind, validation', async () => {
  store('US', 'USD');
  const body = {
    registration_label: 'Seller permit', inclusive: false, default_service_index: 0, default_product_index: 1,
    categories: [{ label: 'Services', components: [{ label: 'State', rate: 0 }] }, { label: 'Retail', components: [{ label: 'State', rate: 6 }, { label: 'City', rate: '2.25' }] }],
  };
  const { active } = ok(await app.call('PUT', '/tax-packs/manual', body));
  assert.deepEqual([active.origin, active.publisher, active.registration_label], ['local', 'local', 'Seller permit']);
  assert.deepEqual(active.categories.map((entry) => entry.rate), [0, 8.25, 0]);
  const retail = await product({ price: 20, kind: 'retail' });
  const cut = await product({ price: 40 });
  const summary = await preview([{ product_id: retail.id }, { product_id: cut.id }]);
  assert.deepEqual([summary.tax_amount, summary.total], [1.65, 61.65]);
  assert.deepEqual(summary.tax_breakdown.map((line) => [line.title, line.amount]), [['State', 1.2], ['City', 0.45]]);
  for (const bad of [
    { categories: [] }, { inclusive: 'yes' }, { default_service_index: 7 }, { categories: [{ label: '', components: [{ label: 'x', rate: 1 }] }] },
    { categories: [{ label: 'A', components: [] }], default_product_index: 0 }, { categories: [{ label: 'A', components: [{ label: 'x', rate: 101 }] }], default_product_index: 0 },
    { categories: [{ label: 'A', components: [{ label: 'x', rate: -1 }] }], default_product_index: 0 }, { categories: [{ label: 'A', components: [{ label: 'x', rate: 'NaN' }] }], default_product_index: 0 },
  ]) assert.equal((await app.call('PUT', '/tax-packs/manual', { ...body, ...bad })).status, 400, JSON.stringify(bad));
});

test('products accept only categories of the active pack, and can clear them', async () => {
  store('IN', 'INR');
  ok(await activate('IN'));
  const p = await product({ tax_category_id: 'shampoo_oil' });
  assert.equal(p.tax_category_id, 'shampoo_oil');
  assert.equal((await app.call('POST', '/products', { name: 'X', price: 1, tax_category_id: 'nope' })).status, 400);
  assert.equal(ok(await app.call('PUT', `/products/${p.id}`, { name: 'Renamed' })).product.tax_category_id, 'shampoo_oil');
  assert.equal(ok(await app.call('PUT', `/products/${p.id}`, { tax_category_id: null })).product.tax_category_id, null);
});

test('signed packs: unsigned, tampered, foreign and FloCafe artifacts are refused', () => {
  store('IN', 'INR');
  const text = india();
  const install = (artifact, signature) => () => packs.installSignedPack(artifact, signature, publicKey);
  assert.throws(install(text, ''), /signature/);
  assert.throws(install(text.replace('"rate":"9"', '"rate":"1"'), signed(text)), /signature/);
  assert.throws(() => packs.installSignedPack(text, signed(text)), /signature/); // not the publisher's key
  const cafe = india({ app: undefined });
  assert.throws(install(cafe, signed(cafe)), /not a FloSalon/);
  const french = JSON.stringify({ ...bundled('FR'), version: '2.0.0' });
  assert.throws(install(french, signed(french)), /for FR/);
  const invalid = india({ rules: [] });
  assert.throws(install(invalid, signed(invalid)), /validation/);
  const later = india({ minFloVersion: '99.0.0' });
  assert.throws(install(later, signed(later)), /needs 99/);
});

test('a stored pack edited after installation cannot be activated', () => {
  store('IN', 'INR');
  const text = india({ version: '1.0.2' });
  packs.installSignedPack(text, signed(text), publicKey);
  const db = app.db.getDatabase();
  packs.activatePack({ id: 'salon-in', version: '1.0.2' }, 'owner', publicKey);
  assert.equal(packs.getActivePack().version, '1.0.2');
  packs.deactivatePack();
  const row = db.prepare("SELECT pack_json FROM tax_packs WHERE version = '1.0.2'").get();
  const envelope = JSON.parse(row.pack_json);
  envelope.artifact = envelope.artifact.replace('"rate":"9"', '"rate":"1"');
  const digest = crypto.createHash('sha256').update(envelope.artifact).digest('hex');
  db.prepare("UPDATE tax_packs SET pack_json = ?, digest = ? WHERE version = '1.0.2'").run(JSON.stringify(envelope), digest);
  assert.throws(() => packs.activatePack({ id: 'salon-in', version: '1.0.2' }, 'owner', publicKey), /not signed by a trusted/);
  db.prepare("UPDATE tax_packs SET pack_json = replace(pack_json, '\"rate\":\"9\"', '\"rate\":\"1\"') WHERE id = 'salon-in' AND version = '1.0.0'").run();
  assert.throws(() => packs.activatePack({ id: 'salon-in', version: '1.0.0' }, 'owner', publicKey), /not signed by a trusted/);
  db.prepare("DELETE FROM tax_packs WHERE id = 'salon-in'").run();
});

function fakeCatalog(artifact, { digest, signature = signed(artifact), host = 'https://github.com/FreeOpenSourcePOS/FloSalon-Plugins/releases/download/x', version = '1.0.3' } = {}) {
  const requested = [];
  const body = {
    [TAX_PACK_CATALOG_URL]: JSON.stringify({ schemaVersion: 1, packs: [{
      id: 'salon-in', publisher: 'FreeOpenSourcePOS', country: 'IN', version, downloadUrl: `${host}/p.json`, signatureUrl: `${host}/p.json.sig`,
      digest: digest ?? crypto.createHash('sha256').update(artifact).digest('hex'),
    }] }),
    [`${host}/p.json`]: artifact, [`${host}/p.json.sig`]: signature,
  };
  const fetch = async (url) => { requested.push(url); return new Response(body[url] ?? 'missing', { status: body[url] ? 200 : 404 }); };
  return { fetch, requested };
}

test('check-updates installs a newer signed pack without activating it', async () => {
  store('IN', 'INR');
  const { fetch } = fakeCatalog(india({ version: '1.3.0' }), { version: '1.3.0' });
  const result = await packs.checkForUpdates(fetch, publicKey);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.installed.map((pack) => [pack.version, pack.origin, pack.is_active]), [['1.3.0', 'signed', false]]);
  assert.equal(packs.getActivePack(), null);
  assert.deepEqual((await packs.checkForUpdates(fetch, publicKey)).installed, []);
});

test('check-updates refuses bad downloads and fails softly', async () => {
  const text = india({ version: '1.3.1' });
  const status = async (options, artifact = text) => {
    const { fetch } = fakeCatalog(artifact, { version: '1.3.1', ...options });
    const result = await packs.checkForUpdates(fetch, publicKey);
    assert.deepEqual(result.installed, []);
    return result.status;
  };
  assert.equal(await status({ digest: '0'.repeat(64) }), 'unavailable');
  assert.equal(await status({ signature: 'AAAA' }), 'unavailable');
  assert.equal(await status({ host: 'https://example.com/releases' }), 'unavailable');
  assert.equal(await status({}, india({ version: '1.3.9' })), 'unavailable'); // catalog says 1.3.1
  assert.equal((await packs.checkForUpdates(async () => new Response('Not Found', { status: 404 }))).status, 'unavailable');
  assert.equal((await packs.checkForUpdates(async () => { throw new Error('no network'); })).status, 'unavailable');
  set({ offline_mode: 'true' });
  const { fetch, requested } = fakeCatalog(text);
  assert.deepEqual(await packs.checkForUpdates(fetch, publicKey), { status: 'offline', installed: [] });
  assert.equal(requested.length, 0);
  assert.equal(ok(await app.call('POST', '/tax-packs/check-updates')).status, 'offline');
  set({ offline_mode: 'false' });
});

test('a pack that ends hands over to its next version, and open orders keep theirs', async (t) => {
  store('VN', 'VND');
  set({ timezone: 'Asia/Ho_Chi_Minh' });
  const p = await product({});
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-31T16:00:00Z') });
  const token = ok(await app.call('POST', '/auth/login', { identifier: 'owner@example.com', password: 'owner-pass' }, '')).access_token;
  ok(await app.call('POST', '/tax-packs/activate', { id: 'salon-vn', version: '1.0.0', acknowledge_disclaimer: true }, token));
  const version = (row) => JSON.parse(row.tax_snapshot).packVersion;
  const sell = async () => ok(await app.call('POST', '/orders', { items: [{ product_id: p.id }] }, token)).order;
  const open = await sell();
  assert.equal(version(open), '1.0.0');
  t.mock.timers.setTime(new Date('2026-12-31T17:00:00Z').getTime()); // Midnight in Vietnam.
  assert.equal(version(await sell()), '1.1.0');
  const { active } = ok(await app.call('GET', '/tax-packs', undefined, token));
  assert.deepEqual([active.version, active.expired], ['1.1.0', false]);
  const added = ok(await app.call('POST', `/orders/${open.id}/items`, { items: [{ product_id: p.id }] }, token)).order;
  assert.equal(version(added), '1.0.0');
});

test('only packs from before the first release may name 1.0.0 on an older app', (t) => {
  t.mock.method(require('electron').app, 'getVersion', () => '0.2.0');
  const check = (pack) => packs.validatePack(pack, pack.country).checks.find(({ id }) => id === 'app-version').passed;
  assert.equal(check(bundled('IN')), true);
  assert.equal(check({ ...bundled('IN'), version: '1.0.1' }), false);
  assert.equal(check({ ...bundled('IN'), version: '1.0.1', minFloVersion: '0.2.0' }), true);
  assert.equal(check({ ...bundled('IN'), id: 'salon-new' }), false);
});
