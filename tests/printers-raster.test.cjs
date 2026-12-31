process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const electron = require('electron'); // the stub of electron-mock.cjs
const { startApp } = require('./helpers/app.cjs');
const { buildEscPos } = require('../dist/main/printers/escpos');
const { encodeRaster, MAX_BAND_ROWS } = require('../dist/main/printers/raster');
const { resolveRasterWidth } = require('../dist/main/printers/profiles');
const { renderReceipt } = require('../dist/main/printers/receipt');
const labels = require('../dist/main/printers/receipt-labels.json');

const IMAGE = Buffer.from([0x1d, 0x76, 0x30, 0x00]);
const DRAWER = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);
const count = (data, part) => { let n = 0; for (let i = data.indexOf(part); i >= 0; i = data.indexOf(part, i + 1)) n++; return n; };
const plain = (line) => `${line.text}|${line.right ?? ''}`.replace(/[\u2066\u2067\u2069]/g, '');

const receipt = (settings = {}, options = {}) => renderReceipt({
  bill: {
    bill_number: 'B-7', created_at: '2026-01-01T12:00:00Z', subtotal: 1400, discount_amount: 100, tax_amount: 65, round_off: 0.5, total: 1365.5,
    paid_amount: 1500, balance: 0, payment_details: '[{"method":"cash","amount":1500},{"method":"UPI","amount":0}]',
    tax_breakdown: '[{"title":"CGST","rate":2.5,"amount":32.5},{"title":"SGST","rate":2.5,"amount":32.5}]',
  },
  order: { status: 'cancelled', stylist_id: 'a' },
  items: [
    { product_name: 'Café cut – deluxe', quantity: 2, unit_price: 600, subtotal: 1150, discount_amount: 50, addons: '[{"name":"Oil","price":20}]', special_instructions: 'Short' },
    { product_name: 'Shave', quantity: 1, unit_price: 250, subtotal: 250, performed_by_user_id: 'b' },
  ],
  staff: { a: 'Ravi', b: 'José' },
  settings: { country: 'IN', currency: 'INR', timezone: 'UTC', business_name: 'Glow', business_address: '1 Lake Road', business_phone: '+91 98', gstin: '27A', bill_show_gstn: 'true', ...settings },
  latin: true, ...options,
});

test('English text receipts keep their exact bytes', () => {
  const hash = (latin) => createHash('sha256')
    .update(buildEscPos(receipt({}, { latin }).lines, { columns: 42, latin, cut: 'partial', copies: 2, openDrawer: true })).digest('hex');
  // Taken from the version before receipts could be images, with the staff label now "Served by".
  assert.deepEqual([hash(true), hash(false)], ['ddc09dcc8d732196706652f61716b226cfc1716e40184d443cdcd79d4bf2038d', 'a24eda5024340362131deabda88f76c58a5ee4f38615a4ee787148dde30b86eb']);
});

test('image commands', () => {
  const data = Buffer.from(Array.from({ length: 63 * 450 }, (_, i) => i % 251));
  const bytes = encodeRaster({ width: 504, height: 450, data });
  let at = 0;
  const seen = [];
  const pixels = [];
  while (at < bytes.length) {
    assert.deepEqual(bytes.subarray(at, at + 4), IMAGE);
    const [across, rows] = [bytes.readUInt16LE(at + 4), bytes.readUInt16LE(at + 6)];
    seen.push([across, rows]);
    pixels.push(bytes.subarray(at + 8, at + 8 + across * rows));
    at += 8 + across * rows;
  }
  assert.deepEqual(seen, [[63, MAX_BAND_ROWS], [63, MAX_BAND_ROWS], [63, 50]]);
  assert.deepEqual(Buffer.concat(pixels), data);
  assert.throws(() => encodeRaster({ width: 504, height: 451, data }), /damaged/);
  assert.throws(() => encodeRaster({ width: 504, height: 0, data: Buffer.alloc(0) }), /damaged/);
});

test('an image is never wider than the printer', () => {
  const width = (paper_width, profile_id = null, columns = null) => resolveRasterWidth({ paper_width, profile_id, columns });
  assert.deepEqual([width('58mm'), width('80mm'), width('80mm', 'epson-tm-t20'), width('80mm', 'epson-tm-t88')], [384, 504, 576, 504]);
  assert.deepEqual([width('80mm', null, 48), width('80mm', null, 64), width('80mm', 'epson-tm-t88', 56), width('58mm', null, 42)], [576, 576, 504, 384]);
  assert.deepEqual([width('58mm', 'epson-tm-t88'), width('58mm', null, 24)], [360, 288]);
});

test('every language: labels are translated, amounts and tax lines are those of the text receipt', () => {
  const english = receipt({ language: 'en' });
  const amounts = (rendered) => rendered.lines.map((line) => plain({ text: '', right: line.right })).filter((text) => text !== '|' && !text.includes('('));
  assert.equal(Object.keys(labels).length, 32);
  for (const language of Object.keys(labels)) {
    const image = receipt({ language }, { image: true });
    assert.deepEqual(image.warnings, [], language);
    assert.deepEqual(amounts(image), amounts(english), language);
    const text = image.lines.map(plain).join('\n');
    for (const part of ['CGST 2.5%|32.50', 'SGST 2.5%|32.50', 'Café cut – deluxe', 'José', '2 x 600.00', 'UPI', `${labels[language].total}|`, labels[language].thanks]) {
      assert.ok(text.includes(part), `${language}: ${part}\n${text}`);
    }
  }
  assert.equal(receipt({ language: 'es' }, { latin: true }).lines.some((line) => line.text === 'Descuento'), true);
  assert.equal(receipt({ language: 'hi' }).lines.some((line) => line.text === 'Discount'), true, 'text falls back to English labels');
});

/** Stands in for Chromium: `draw` answers with a result, throws, or never answers. */
function fakeChromium() {
  const chromium = { jobs: [], opened: 0, closed: 0, draw: ({ width }) => ({ width, height: 250, data: Buffer.alloc((width / 8) * 250, 0xaa).toString('base64') }) };
  electron.BrowserWindow = class {
    constructor(options) {
      chromium.opened += 1;
      assert.deepEqual([options.show, options.webPreferences.sandbox, options.webPreferences.nodeIntegration], [false, true, false]);
      this.webContents = {
        setWindowOpenHandler() {}, on() {},
        executeJavaScript: async (code) => {
          const job = JSON.parse(/\)\((\{"lines".*\})\); \} catch/s.exec(code)[1]);
          chromium.jobs.push(job);
          return chromium.draw(job);
        },
      };
    }
    async loadURL(url) { assert.equal(url, 'about:blank'); if (chromium.brokenPage) throw new Error('No page'); }
    isDestroyed() { return this.gone === true; }
    destroy() { this.gone = true; chromium.closed += 1; }
  };
  return chromium;
}

test('text or image, chosen per receipt', async (t) => {
  const app = await startApp();
  t.after(async () => { delete electron.BrowserWindow; await app.close(); });
  const { call, db } = app;
  const chromium = fakeChromium();
  const order = (await call('POST', '/orders', { stylist_id: 1, items: [{ product_id: 'prod-1', quantity: 1 }] })).body.order;
  const bill = (await call('POST', '/bills/generate', { order_id: order.id })).body.bill;
  db.getDatabase().prepare("UPDATE bills SET payment_details = '[{\"method\":\"cash\",\"amount\":5}]'").run();
  const printer = (await call('POST', '/printers', { name: 'Till', connection_type: 'webusb', paper_width: '58mm' })).body.printer;
  const configure = (values) => call('PUT', `/printers/${printer.id}`, values);
  const print = async (url = '/printers/print-bill') => {
    chromium.jobs = [];
    const res = await call('POST', url, { billId: bill.id, printer_id: printer.id });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return { data: Buffer.from(res.body.bytes), warnings: res.body.warnings, job: chromium.jobs[0] };
  };
  const name = (value) => db.getDatabase().prepare('UPDATE order_items SET product_name = ?').run(value);

  await t.test('English with Latin letters stays text', async () => {
    name('Café cut');
    const { data, warnings } = await print();
    assert.deepEqual([count(data, IMAGE), warnings, chromium.opened], [0, undefined, 0]);
    assert.ok(data.includes('TOTAL'));
  });

  await t.test('another script becomes an image, with cut, copies and drawer', async () => {
    name('ตัดผม');
    await configure({ copies: 2, cut_mode: 'full', cash_drawer_enabled: true });
    const { data, warnings, job } = await print();
    assert.deepEqual([job.width, job.language, job.rtl, warnings], [384, 'en', false, undefined]);
    assert.ok(job.lines.some((line) => line.text.includes('ตัดผม')));
    assert.equal(data.subarray(0, 5).toString('hex'), '1b401b6100');
    assert.deepEqual(data.subarray(5, 13), Buffer.from([0x1d, 0x76, 0x30, 0, 48, 0, 200, 0]));
    assert.deepEqual([count(data, IMAGE), count(data, Buffer.from([0x1b, 0x64, 5, 0x1d, 0x56, 0])), count(data, DRAWER)], [4, 2, 1]);
    assert.ok(data.subarray(-5).equals(DRAWER));
    assert.ok(!data.includes('TOTAL'));
    await configure({ copies: 1, cut_mode: 'none' });
  });

  await t.test('the store language picks the labels and direction', async () => {
    name('Haircut');
    await call('PUT', '/settings/business', { language: 'ar' });
    await configure({ paper_width: '80mm', profile_id: 'epson-tm-t20' });
    const { data, job } = await print();
    assert.deepEqual([job.width, job.rtl, data.readUInt16LE(data.indexOf(IMAGE) + 4)], [576, true, 72]);
    assert.ok(job.lines.some((line) => line.text === labels.ar.total));

    await call('PUT', '/settings/business', { language: 'es' });
    const spanish = await print();
    assert.equal(spanish.job, undefined, 'this printer has every Spanish letter');
    assert.ok(spanish.data.includes('Descuento') || spanish.data.includes('Efectivo'));
    await configure({ profile_id: null });
    assert.ok((await print()).job, 'this printer has no accents');
  });

  await t.test('the test page shows an image when receipts will be images', async () => {
    await call('PUT', '/settings/business', { language: 'hi' });
    const { data } = await print(`/printers/${printer.id}/test`);
    assert.ok(data.includes('1234567890') && data.includes(IMAGE));
    await call('PUT', '/settings/business', { language: 'en' });
    assert.equal(count((await print(`/printers/${printer.id}/test`)).data, IMAGE), 0);
  });

  await t.test('impact printers never get images', async () => {
    await call('PUT', '/settings/business', { language: 'hi' });
    await configure({ profile_id: 'escpos-impact-76' });
    const { data, job } = await print();
    assert.deepEqual([job, count(data, IMAGE)], [undefined, 0]);
    assert.ok(data.includes('TOTAL'));
    await configure({ profile_id: null, cut_mode: 'partial' });
  });

  await t.test('a network printer gets the same image bytes', async () => {
    const received = [];
    const server = net.createServer((socket) => socket.on('data', (chunk) => received.push(chunk)).on('error', () => {}));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    await configure({ copies: 5 });
    const { data } = await print();
    await configure({ connection_type: 'network', ip_address: '127.0.0.1', port: server.address().port });
    const res = await call('POST', '/printers/print-bill', { billId: bill.id, printer_id: printer.id });
    assert.deepEqual(res.body, { success: true });
    await new Promise((resolve) => server.close(resolve));
    assert.ok(Buffer.concat(received).subarray(0, data.length).equals(data));
    await configure({ connection_type: 'webusb', copies: 1 });
  });

  await t.test('text prints when drawing fails', async () => {
    const good = chromium.draw;
    db.getDatabase().prepare('UPDATE bills SET printed_at = NULL').run();
    const failures = [
      () => { throw new Error('The window is gone'); },
      () => ({ error: 'Error: No installed font has x' }),
      () => null,
      ({ width }) => ({ width, height: 9, data: 'AAAA' }),
      ({ width }) => ({ width: width + 8, height: 1, data: Buffer.alloc(width / 8 + 1).toString('base64') }),
    ];
    for (const draw of failures) {
      chromium.draw = draw;
      const { data, warnings } = await print();
      assert.deepEqual(warnings, [labels.hi.plainWarning]);
      assert.deepEqual([count(data, IMAGE), count(data, DRAWER), count(data, Buffer.from([0x1d, 0x56, 1]))], [0, 1, 1]);
      assert.ok(data.includes('TOTAL'));
    }
    name('ตัดผม');
    const { warnings } = await print();
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Thai.*item names/);
    chromium.draw = good;
    assert.ok((await print()).data.includes(IMAGE), 'the next receipt draws again');
  });

  await t.test('a renderer that hangs does not hold up the receipt', async () => {
    chromium.draw = () => new Promise(() => {});
    const started = Date.now();
    const { data } = await print();
    assert.ok(data.includes('TOTAL'));
    assert.ok(Date.now() - started < 8000);
  });
});

test('Chromium draws every language', { skip: process.platform === 'linux' && !process.env.DISPLAY && 'needs a display' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flosalon-draw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const languages = Object.keys(labels);
  const jobs = languages.flatMap((language) => [384, 576].map((width) =>
    ({ lines: receipt({ language }, { image: true }).lines, width, language, rtl: ['ar', 'fa', 'ur'].includes(language) })));
  // One bold label and amount alone, to see on which side each lands.
  for (const rtl of [false, true]) jobs.push({ lines: [{ text: '', right: '1', bold: true }], width: 384, language: rtl ? 'ar' : 'en', rtl });
  fs.writeFileSync(path.join(dir, 'jobs.json'), JSON.stringify(jobs));
  const { ELECTRON_RUN_AS_NODE: _asNode, ...env } = process.env;
  execFileSync(process.execPath, [path.join(__dirname, 'helpers/draw-app.cjs'), path.join(dir, 'jobs.json'), path.join(dir, 'results.json')], { env, timeout: 60_000, stdio: 'ignore' });
  const results = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
  assert.equal(results.length, jobs.length);

  /** Columns of dots that hold ink. */
  const ink = (base64) => {
    const data = Buffer.from(base64, 'base64');
    const columns = new Set();
    let at = data.indexOf(IMAGE);
    let height = 0;
    while (data.subarray(at, at + 4).equals(IMAGE)) {
      const [across, rows] = [data.readUInt16LE(at + 4), data.readUInt16LE(at + 6)];
      for (let i = 0; i < across * rows; i++) for (let bit = 0; bit < 8; bit++) if (data[at + 8 + i] & (0x80 >> bit)) columns.add((i % across) * 8 + bit);
      height += rows;
      at += 8 + across * rows;
    }
    assert.equal(data.subarray(at).toString('hex'), '1b64051d56011b700019fa', 'feed, cut and drawer follow the image');
    return { height, columns: [...columns].sort((a, b) => a - b) };
  };
  jobs.slice(0, -2).forEach((job, index) => {
    const { data, error } = results[index];
    if (process.platform === 'linux' && /No installed font/.test(error)) return;
    assert.equal(error, undefined, job.language);
    const { height, columns } = ink(data);
    assert.ok(height > 700 && height < 2500, `${job.language}: ${height}`);
    assert.equal(columns.at(-1), job.width - 1, 'rules reach the edge');
  });
  assert.ok(ink(results.at(-2).data).columns[0] > 350, 'amounts are on the right');
  assert.ok(ink(results.at(-1).data).columns.at(-1) < 34, 'and on the left in Arabic');
});

test('drawings take turns, and a window that fails to load is closed', async (t) => {
  t.after(() => { delete electron.BrowserWindow; });
  const { drawLines } = require('../dist/main/printers/raster-renderer');
  const chromium = fakeChromium();
  const good = chromium.draw;
  let drawing = 0;
  chromium.draw = async (job) => {
    drawing += 1;
    assert.equal(drawing, 1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    drawing -= 1;
    if (job.lines[0].text === 'bad') throw new Error('No font');
    return good(job);
  };
  const draw = (text) => drawLines({ lines: [{ text }], width: 384, language: 'hi', rtl: false });
  const results = await Promise.allSettled([draw('one'), draw('bad'), draw('two')]);
  assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected', 'fulfilled']);
  chromium.draw = () => { throw new Error('Reset'); };
  await assert.rejects(draw('reset'));
  chromium.brokenPage = true;
  await assert.rejects(draw('three'), /No page/);
  assert.equal(chromium.closed, chromium.opened);
});

test('a curly apostrophe in a label does not need an image', () => {
  assert.ok(labels.sq.balanceDue.includes('’'));
  const unpaid = { bill_number: 'B-8', created_at: '2026-01-01T12:00:00Z', subtotal: 100, total: 100, paid_amount: 0, balance: 100, payment_details: null, tax_breakdown: '[]' };
  const page = receipt({ language: 'sq' }, { bill: unpaid, items: [{ product_name: 'Cut', quantity: 1, unit_price: 100, subtotal: 100 }] });
  assert.equal(page.exact, true);
  assert.ok(page.lines.some((line) => plain(line).includes("Për t'u paguar")));
});
