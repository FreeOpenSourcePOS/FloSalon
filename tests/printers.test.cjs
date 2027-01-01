process.env.NODE_ENV = 'test'; // lets the printer code connect to 127.0.0.1
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const os = require('node:os');
const { startApp } = require('./helpers/app.cjs');
const { createValidatedPrinterLookup, validateNetworkPrinterTarget } = require('../dist/main/printers/network-target');
const { discoverLanPrinters, localScanTargets } = require('../dist/main/printers/lan-discovery');
const { toPrintable, encodePrintable } = require('../dist/shared/print/text');
const { buildEscPos, layoutLine } = require('../dist/main/printers/escpos');
const { renderReceipt } = require('../dist/main/printers/receipt');
const { openSocket } = require('../dist/main/printers/escpos-status');

const DLE_EOT = Buffer.from([0x10, 0x04]);
const DRAWER = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);
const PARTIAL_CUT = Buffer.from([0x1d, 0x56, 0x01]);
const FULL_CUT = Buffer.from([0x1d, 0x56, 0x00]);

/** A TCP printer that records jobs and answers status queries from `status` (null = silent). */
async function fakePrinter() {
  const printer = { jobs: [], status: { 1: 0x12, 2: 0x12, 3: 0x12, 4: 0x12 } };
  const server = net.createServer((socket) => {
    const chunks = [];
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      if (chunk.subarray(0, 2).equals(DLE_EOT) || chunk.includes(DLE_EOT)) {
        const at = chunk.indexOf(DLE_EOT);
        chunks.push(chunk.subarray(0, at));
        if (printer.status) socket.write(Buffer.from([printer.status[chunk[at + 2]]]));
      } else chunks.push(chunk);
    });
    socket.on('close', () => {
      const data = Buffer.concat(chunks);
      if (data.length) printer.jobs.push(data);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  printer.port = server.address().port;
  printer.close = () => new Promise((resolve) => server.close(resolve));
  printer.next = async () => {
    for (let i = 0; i < 100 && !printer.jobs.length; i++) await new Promise((r) => setTimeout(r, 20));
    return printer.jobs.shift();
  };
  return printer;
}

const count = (data, part) => { let n = 0; for (let i = data.indexOf(part); i >= 0; i = data.indexOf(part, i + 1)) n++; return n; };

/** Printed rows, with the control sequences this app emits removed. */
function rows(data) {
  const out = [];
  let row = '';
  for (let i = 0; i < data.length; i++) {
    const [b, c] = [data[i], data[i + 1]];
    if (b === 0x1b) i += c === 0x40 ? 1 : c === 0x70 ? 4 : 2;
    else if (b === 0x1d) i += 2;
    else if (b === 0x0a) { out.push(row); row = ''; } else row += String.fromCharCode(b);
  }
  return out;
}

test('printer management, bills and permissions', async (t) => {
  const app = await startApp();
  const fake = await fakePrinter();
  t.after(async () => { await fake.close(); await app.close(); });
  const { call, db } = app;
  const sql = () => db.getDatabase();

  await call('PUT', '/settings/business', {
    business_name: 'Glow Studio', business_address: '12 Lake Road\nPune', business_phone: '+91 98765 43210',
    gstin: '27ABCDE1234F1Z5', bill_show_gstn: true, timezone: 'Asia/Kolkata',
  });
  const stylist = (await call('POST', '/staff', { name: 'Ravi', email: 'r@example.com', password: 'ravi-pass', role: 'stylist' })).body.staff;
  const asStylist = (await call('POST', '/auth/login', { identifier: 'r@example.com', password: 'ravi-pass' })).body.access_token;

  const order = (await call('POST', '/orders', {
    stylist_id: stylist.id,
    items: [{ product_id: 'prod-1', quantity: 2 }, { product_id: 'prod-4', quantity: 1, addons: [{ name: 'Deep conditioning treatment with argan oil', price: 100 }] }],
  })).body.order;
  const bill = (await call('POST', '/bills/generate', { order_id: order.id })).body.bill;
  // Fixed numbers, so the receipt does not depend on the tax engine.
  sql().prepare("UPDATE order_items SET tax_amount = 0, tax_breakdown = '[]'").run();
  sql().prepare(`UPDATE bills SET subtotal = 3300, discount_amount = 300, tax_amount = 150.5, round_off = 0.5, total = 3151, paid_amount = 1000,
    balance = 2151, created_at = '2026-01-31 20:00:00', payment_details = ?, tax_breakdown = ? WHERE id = ?`)
    .run(JSON.stringify([{ method: 'cash', amount: 1000 }]),
      JSON.stringify([{ title: 'CGST', rate: 2.5, amount: 75.25 }, { title: 'SGST', rate: 2.5, amount: 75.25 }]), bill.id);

  // The seeded printer exists, so a new one is not the default unless asked.
  const made = await call('POST', '/printers', {
    name: 'Front desk', connection_type: 'network', ip_address: '127.0.0.1', port: fake.port, paper_width: '80mm', profile_id: 'epson-tm-t20', is_default: true,
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const printer = made.body.printer;
  assert.deepEqual([printer.effective_columns, printer.cut_mode, printer.copies, printer.is_default], [48, 'partial', 1, 1]);

  await t.test('test page', async () => {
    assert.deepEqual(await call('POST', `/printers/${printer.id}/test`), { status: 200, body: { success: true } });
    const data = await fake.next();
    assert.equal(data.subarray(0, 2).toString('hex'), '1b40');
    assert.ok(rows(data).some((row) => row === '1234567890'.repeat(5).slice(0, 48)));
    assert.equal(count(data, PARTIAL_CUT), 1);
  });

  await t.test('bill on 80 mm and 58 mm', async () => {
    for (const [paper_width, profile_id, columns] of [['80mm', 'epson-tm-t20', 48], ['80mm', null, 42], ['58mm', null, 32]]) {
      assert.equal((await call('PUT', `/printers/${printer.id}`, { paper_width, profile_id })).body.printer.effective_columns, columns);
      assert.deepEqual((await call('POST', '/printers/print-bill', { billId: bill.id }, asStylist)).body, { success: true });
      const printed = rows(await fake.next());
      assert.ok(printed.every((row) => row.length <= columns), printed.filter((row) => row.length > columns).join('|'));
      const text = printed.join('\n');
      const line = (left, right) => assert.ok(printed.includes(left + right.padStart(columns - left.length)), `${left} ${right}\n${text}`);
      line('Subtotal', '3,300.00');
      line('Discount', '-300.00');
      line('CGST 2.5%', '75.25');
      line('SGST 2.5%', '75.25');
      line('Round off', '0.50');
      line('TOTAL', 'INR 3,151.00');
      line('Cash', '1,000.00');
      line('Paid', 'INR 1,000.00');
      line('Balance due', 'INR 2,151.00');
      line('Haircut', '700.00');
      for (const part of ['Glow Studio', '12 Lake Road', 'Pune', 'Phone: +91 98765 43210', 'GSTIN: 27ABCDE1234F1Z5', 'Served by: Ravi', '2 x 350.00', 'Date: 2026-02-01 01:30', bill.bill_number]) {
        assert.ok(text.includes(part), `${part}\n${text}`);
      }
      assert.doesNotMatch(text, /KOT|KITCHEN/i);
    }
  });

  await t.test('hidden fields', async () => {
    await call('PUT', '/settings/business', { bill_show_name: false, bill_show_address: false, bill_show_phone: false, bill_show_gstn: false });
    await call('POST', '/printers/print-bill', { orderId: order.id, printer_id: printer.id });
    assert.doesNotMatch(rows(await fake.next()).join('\n'), /Glow|Lake|Phone|GSTIN/);
    await call('PUT', '/settings/business', { bill_show_name: true });
  });

  await t.test('copies, cut modes and drawer', async () => {
    await call('PUT', `/printers/${printer.id}`, { copies: 3, cut_mode: 'full', cash_drawer_enabled: true });
    sql().prepare('UPDATE bills SET printed_at = NULL').run();
    await call('POST', '/printers/print-bill', { billId: bill.id });
    const first = await fake.next();
    assert.deepEqual([count(first, FULL_CUT), count(first, DRAWER), count(first, Buffer.from('TOTAL'))], [3, 1, 3]);
    await call('PUT', `/printers/${printer.id}`, { copies: 1, cut_mode: 'none' });
    await call('POST', '/printers/print-bill', { billId: bill.id });
    const again = await fake.next();
    assert.deepEqual([again.indexOf(Buffer.from([0x1d, 0x56])), count(again, DRAWER)], [-1, 0], 'a reprint must not open the drawer');
    assert.equal((await call('POST', `/printers/${printer.id}/open-drawer`)).status, 200);
    assert.deepEqual(await fake.next(), DRAWER);
    await call('PUT', `/printers/${printer.id}`, { cash_drawer_enabled: false });
    assert.equal((await call('POST', `/printers/${printer.id}/open-drawer`)).status, 409);
  });

  await t.test('status', async () => {
    const status = async (bytes) => { fake.status = bytes; return (await call('GET', `/printers/${printer.id}/status`)).body.status; };
    const ready = { 1: 0x12, 2: 0x12, 3: 0x12, 4: 0x12 };
    assert.equal(await status(ready), 'online');
    assert.equal(await status({ ...ready, 1: 0x1a, 2: 0x32, 4: 0x72 }), 'paper_out');
    assert.equal(await status({ ...ready, 1: 0x1a, 2: 0x16 }), 'cover_open');
    assert.equal(await status({ ...ready, 1: 0x1a }), 'offline');
    assert.equal(await status(null), 'unknown');
    fake.status = { ...ready, 1: 0x1a };
    const warned = (await call('POST', `/printers/${printer.id}/test`)).body;
    assert.match(warned.warnings[0], /off-line/);
    await fake.next();
    fake.status = ready;
  });

  await t.test('text the printer lacks is reported, amounts stay', async () => {
    sql().prepare("UPDATE order_items SET product_name = 'ตัดผม' WHERE product_id = 'prod-1'").run();
    const printed = await call('POST', '/printers/print-bill', { billId: bill.id });
    assert.equal(printed.body.warnings.length, 1);
    assert.match(printed.body.warnings[0], /Thai.*item names/);
    const text = rows(await fake.next()).join('\n');
    assert.match(text, /Item 1 +700\.00/);
    assert.match(text, /INR 3,151\.00/);
  });

  await t.test('webusb returns the bytes', async () => {
    const web = (await call('POST', '/printers', { name: 'Browser', connection_type: 'webusb', paper_width: '58mm' })).body.printer;
    for (const [url, body] of [[`/printers/${web.id}/test`], ['/printers/print-bill', { billId: bill.id, printer_id: web.id }]]) {
      const res = (await call('POST', url, body)).body;
      assert.equal(res.webusb, true);
      assert.ok(rows(Buffer.from(res.bytes)).every((row) => row.length <= 32));
    }
    app.db.getDatabase().prepare('UPDATE bills SET printed_at = NULL WHERE id = ?').run(bill.id);
    assert.equal((await call('POST', `/printers/print-bill/${bill.id}/printed`, undefined, asStylist)).status, 200);
    assert.ok(app.db.getDatabase().prepare('SELECT printed_at p FROM bills WHERE id = ?').get(bill.id).p);
    assert.equal((await call('POST', '/printers/print-bill/999999/printed')).status, 404);
    await call('DELETE', `/printers/${web.id}`);
  });

  await t.test('failures are not reported as success', async () => {
    const closed = await fakePrinter();
    await closed.close();
    const dead = (await call('POST', '/printers', { name: 'Dead', connection_type: 'network', ip_address: '127.0.0.1', port: closed.port })).body.printer;
    assert.equal((await call('POST', `/printers/${dead.id}/test`)).status, 502);
    assert.equal((await call('GET', `/printers/${dead.id}/status`)).body.status, 'offline');
    await call('DELETE', `/printers/${dead.id}`);
    assert.equal((await call('POST', '/printers/print-bill', { billId: 99999 })).status, 404);
    assert.equal((await call('POST', '/printers/print-bill', { billId: bill.id, printer_id: 'nope' })).status, 404);
  });

  await t.test('permissions', async () => {
    for (const [method, url] of [
      ['POST', '/printers'], ['PUT', `/printers/${printer.id}`], ['DELETE', `/printers/${printer.id}`], ['POST', `/printers/${printer.id}/test`],
      ['POST', `/printers/${printer.id}/set-default`], ['POST', `/printers/${printer.id}/open-drawer`],
      ['GET', '/printers/detect'], ['GET', '/printers/discover'], ['GET', '/printers/profiles'], ['GET', `/printers/${printer.id}/status`],
    ]) assert.equal((await call(method, url, method === 'GET' ? undefined : {}, asStylist)).status, 403, `${method} ${url}`);
    assert.equal((await call('GET', '/printers', undefined, asStylist)).status, 200);
    const { profiles } = (await call('GET', '/printers/profiles')).body;
    assert.deepEqual(Object.keys(profiles[0]).sort(), ['columns', 'cut', 'drawer', 'id', 'label', 'make']);
  });

  await t.test('validation', async () => {
    const base = { name: 'X', connection_type: 'network', ip_address: '192.168.77.5' };
    for (const bad of [
      { ip_address: '8.8.8.8' }, { ip_address: '' }, { ip_address: 'bad host' }, { port: 70000 }, { copies: 0 }, { copies: 50 }, { cut_mode: 'x' },
      { profile_id: 'nope' }, { columns: 5 }, { paper_width: '100mm' }, { name: 'a\nb' }, { connection_type: 'usb', name: '-oraw' },
    ]) assert.equal((await call('POST', '/printers', { ...base, ...bad })).status, 400, JSON.stringify(bad));
  });

  await t.test('there is always one default', async () => {
    const defaults = () => sql().prepare('SELECT id FROM printers WHERE is_default = 1').all().map((row) => row.id);
    assert.deepEqual(defaults(), [printer.id]);
    await call('DELETE', `/printers/${printer.id}`);
    assert.deepEqual(defaults(), ['printer-1']);
    const second = (await call('POST', '/printers', { name: 'Second', connection_type: 'webusb' })).body.printer;
    assert.deepEqual(defaults(), ['printer-1']);
    await call('PUT', '/printers/printer-1', { is_default: false });
    assert.deepEqual(defaults(), [second.id]);
    await call('POST', '/printers/printer-1/set-default');
    assert.deepEqual(defaults(), ['printer-1']);
    await call('DELETE', '/printers/printer-1');
    await call('DELETE', `/printers/${second.id}`);
    assert.equal((await call('POST', '/printers/print-bill', { billId: bill.id })).status, 400);
    assert.equal((await call('POST', '/printers', { name: 'Only', connection_type: 'webusb' })).body.printer.is_default, 1);
  });
});

test('only local network targets are contacted', async (t) => {
  t.mock.method(os, 'networkInterfaces', () => ({ en0: [{ address: '192.168.1.2', family: 'IPv4' }] }));
  assert.match(validateNetworkPrinterTarget('192.168.1.2', 9100), /this computer/);
  for (const host of ['192.168.1.50', '10.0.0.9', '172.31.0.4', '169.254.3.3', 'fd12::5', 'printer.local', '127.0.0.1']) {
    assert.equal(validateNetworkPrinterTarget(host, 9100), null, host);
  }
  for (const host of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '169.254.169.254', '0.0.0.0', '255.255.255.255', '224.0.0.1', '2001:4860:4860::8888', '::ffff:8.8.8.8', 'http://192.168.1.5', 'a b', '', null]) {
    assert.notEqual(validateNetworkPrinterTarget(host, 9100), null, String(host));
  }
  process.env.NODE_ENV = 'production';
  t.after(() => { process.env.NODE_ENV = 'test'; });
  for (const host of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.notEqual(validateNetworkPrinterTarget(host, 9100), null, host);
  await assert.rejects(openSocket('localhost', 9, 500), /local network/);

  const resolveTo = (...addresses) => (_host, _options, callback) => callback(null, addresses.map((address) => ({ address, family: 4 })));
  const look = (resolver) => new Promise((resolve) => createValidatedPrinterLookup(resolver)('printer.local', {}, (error, address) => resolve(error ? 'refused' : address)));
  assert.equal(await look(resolveTo('192.168.1.7')), '192.168.1.7');
  assert.equal(await look(resolveTo('192.168.1.7', '93.184.216.34')), 'refused');
  assert.equal(await look(resolveTo('127.0.0.1')), 'refused');
});

test('LAN discovery merges the scan with mDNS', async () => {
  assert.equal(localScanTargets({ en0: [{ family: 'IPv4', address: '192.168.5.2', netmask: '255.255.255.0', internal: false }] }).length, 253);
  assert.deepEqual(localScanTargets({ en0: [{ family: 'IPv4', address: '8.8.4.4', netmask: '255.255.255.0', internal: false }] }), []);
  const probed = [];
  const found = await discoverLanPrinters({
    hosts: ['192.168.5.10', '192.168.5.11', '8.8.8.8'],
    probe: async (host) => { probed.push(host); return host === '192.168.5.10'; },
    browse: async () => [{ name: 'Till', host: 'till.local', address: '192.168.5.10', port: 9100, type: 'pdl-datastream' }],
  });
  assert.deepEqual(found.map(({ address, port, name }) => [address, port, name]), [['192.168.5.10', 9100, 'Till']]);
  assert.equal(probed.includes('8.8.8.8'), false);
});

test('printable text', () => {
  const plain = (value, latin) => toPrintable(value, latin);
  assert.deepEqual(plain('Café Müller Łódź Phở ñ'), { text: 'Cafe Muller Lodz Pho n', unsupported: [] });
  assert.deepEqual(plain('Café £5', true), { text: 'Café £5', unsupported: [] });
  assert.deepEqual([...encodePrintable('é£')], [0x82, 0x9c]);
  assert.deepEqual(plain('₹५० ٣٤ ０９ 1½ ₦7'), { text: 'Rs50 34 09 1(1/2) NGN7', unsupported: [] });
  for (const [text, script] of [['صالون', 'Arabic'], ['सैलून', 'Devanagari'], ['ตัดผม', 'Thai'], ['美容院', 'Han'], ['Салон', 'Cyrillic'], ['Σαλόνι', 'Greek'], ['💇', 'symbols']]) {
    assert.deepEqual(plain(`${text} 25`), { text: '? 25', unsupported: [script] }, script);
  }
  assert.equal(plain('a\x1b@\x1dV\x00b').text, 'a@Vb');
  for (const columns of [32, 42, 48]) {
    for (const line of [{ text: 'Extra long service name '.repeat(5), right: '1,234.00' }, { text: 'x'.repeat(100), right: '9'.repeat(60) }]) {
      const out = layoutLine(line, columns);
      assert.ok(out.every((row) => row.length <= columns));
      assert.equal(out.join('').replace(/\s/g, ''), (line.text + line.right).replace(/\s/g, ''));
    }
  }
});

test('currencies, tax labels and included tax', () => {
  const receipt = (settings, bill, latin = false) => rows(buildEscPos(renderReceipt({
    bill: { bill_number: 'B1', created_at: '2026-01-01T12:00:00Z', tax_amount: 0, balance: 0, ...bill }, order: {}, items: [], staff: {},
    settings: { timezone: 'UTC', gstin: '123', bill_show_gstn: 'true', ...settings }, latin,
  }).lines, { columns: 32, latin, cut: 'none' })).join('\n');
  const total = { subtotal: 1234.5, total: 1234.5, paid_amount: 1300 };
  assert.match(receipt({ country: 'JP', currency: 'JPY' }, { ...total, total: 1234 }), /TOTAL +JPY 1,234\n/);
  assert.match(receipt({ country: 'KW', currency: 'KWD' }, total), /TOTAL +KWD 1,234\.500\n/);
  assert.match(receipt({ country: 'DE', currency: 'EUR' }, total), /Steuernummer: 123[^]*TOTAL +EUR 1\.234,50\n/);
  assert.match(receipt({ country: 'FR', currency: 'EUR' }, total), /Tax ID: 123[^]*TOTAL +EUR 1 234,50\n/);
  assert.match(receipt({ country: 'US', currency: 'USD' }, total), /EIN: 123[^]*TOTAL +\$ 1,234\.50\n[^]*Change +\$ 65\.50/);
  assert.match(receipt({ country: 'EG', currency: 'EGP' }, total), /TOTAL +EGP 1,234\.50\n/);
  const taxed = { subtotal: 100, tax_amount: 5, tax_breakdown: '[{"title":"VAT","rate":5,"amount":5}]' };
  assert.match(receipt({ country: 'AE', currency: 'AED' }, { ...taxed, total: 105 }), /\nVAT 5% +5\.00/);
  assert.match(receipt({ country: 'AE', currency: 'AED' }, { ...taxed, total: 100 }), /\nIncl\. VAT 5% +5\.00/);
  assert.match(receipt({ country: 'AE', currency: 'AED' }, { ...taxed, tax_amount: 9, total: 109 }), /\nTax +9\.00/);
});
