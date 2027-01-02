process.env.NODE_ENV = 'test'; // lets the printer code connect to 127.0.0.1
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { bypassWindowsQueue, parseWindowsTcpPort } = require('../dist/main/printers/windows-raw-print');
const { printViaNetwork, printViaQueue } = require('../dist/main/printers/transport');
const { buildEscPos } = require('../dist/main/printers/escpos');
const { PRINTER_PROFILES, isKnownDriverOnlyPrinter, resolvePrintArea } = require('../dist/main/printers/profiles');
const ipp = require('../dist/main/printers/ipp-client');
const { detectConnectedPrinters } = require('../dist/main/printers/detect');

const portLine = (values = {}) => `FLO_PRINTER_PORT=${JSON.stringify({
  HostAddress: '192.168.1.50', PortNumber: 9100, Protocol: 1, SNMPEnabled: false, ...values,
})}\r\n`;

test('Windows port line', () => {
  assert.deepEqual(parseWindowsTcpPort(`noise\r\n${portLine({ SNMPEnabled: true })}`),
    { host: '192.168.1.50', port: 9100, protocol: 1, snmpEnabled: true });
  for (const bad of ['', undefined, 'FLO_PRINTER_PORT={', 'FLO_PRINTER_PORT=null', portLine({ HostAddress: '' }), portLine({ PortNumber: 0 })]) {
    assert.equal(parseWindowsTcpPort(bad), undefined);
  }
});

test('a queue refusal before spooling prints straight to the RAW port', async () => {
  const data = Buffer.from('receipt');
  const failure = { ok: false, detail: 'Could not print to "Till": printer is offline' };
  const run = async (stderr, stdout, result = { ok: true }) => {
    const sent = [];
    const outcome = await bypassWindowsQueue(failure, stderr, stdout, data, async (...args) => { sent.push(args); return result; });
    return { outcome, sent };
  };
  const wrapped = (message) => `Exception calling "SendRaw" with "2" argument(s): "${message}"\r\n`;

  for (const refusal of ["printer is set to 'Use Printer Offline' in Windows", 'printer is offline', 'printer is not available']) {
    const { outcome, sent } = await run(wrapped(refusal), portLine());
    assert.equal(outcome.ok, true);
    assert.deepEqual(sent, [['192.168.1.50', 9100, data]]);
  }
  for (const [stderr, stdout] of [
    [wrapped('printer is out of paper'), portLine()],
    [wrapped('WritePrinter failed (Win32 error 5)'), portLine()],
    [wrapped('printer is offline'), portLine({ Protocol: 2 })],
    [wrapped('printer is offline'), ''],
  ]) {
    const { outcome, sent } = await run(stderr, stdout);
    assert.deepEqual([outcome, sent.length], [failure, 0]);
  }
  assert.deepEqual((await run(wrapped('printer is offline'), portLine(), { ok: false, detail: 'no route' })).outcome, failure);
  const noted = (await run(wrapped('printer is offline'), portLine({ SNMPEnabled: true }), { ok: false })).outcome;
  assert.equal(noted.detail, `${failure.detail} (SNMP status is enabled on this printer port)`);
});

test('long network jobs arrive byte for byte', async (t) => {
  const received = [];
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => received.push(chunk));
    socket.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const data = Buffer.from(Array.from({ length: 4096 * 5 + 123 }, (_, i) => i % 251));
  assert.equal((await printViaNetwork('127.0.0.1', server.address().port, data)).ok, true);
  assert.deepEqual(Buffer.concat(received).subarray(0, data.length), data);
});

test('GS W only for 58 mm paper in wider hardware', () => {
  const area = (paper_width, profile_id = null, columns = null) => resolvePrintArea({ paper_width, profile_id, columns });
  assert.deepEqual([area('58mm', 'epson-tm-t20'), area('58mm', 'generic-escpos-80'), area('58mm', 'epson-tm-t88'), area('58mm', 'epson-tm-t20', 30)],
    [384, 384, 384, 360]);
  for (const [paper, profile] of [['80mm', null], ['80mm', 'epson-tm-t20'], ['80mm', 'generic-escpos-80'], ['58mm', null],
    ['58mm', 'xprinter-58'], ['58mm', 'zjiang-58'], ['58mm', 'sunmi-v2'], ['58mm', 'escpos-impact-76'], ['80mm', 'escpos-impact-76']]) {
    assert.equal(area(paper, profile), undefined, `${paper} ${profile}`);
  }
  const data = buildEscPos([], { columns: 32, latin: false, cut: 'none', copies: 2, areaWidth: 384 });
  assert.equal(data.toString('hex'), '1b401d5780011b6405'.repeat(2));
  assert.equal(buildEscPos([], { columns: 32, latin: false, cut: 'none' }).toString('hex'), '1b401b6405');
});

test('only known driver-only queues are flagged', () => {
  for (const names of [['Star TSP100 Cutter (TSP143)'], ['TSP143'], ['EPSON L3150 Series'], ['HP LaserJet M404'], ['Canon_G3000_series'],
    ['Office', 'Brother HL-L2350DW'], ['Zebra ZD220'], ['DYMO LabelWriter 450'], ['Microsoft Print to PDF'], ['Microsoft XPS Document Writer'],
    ['OneNote (Desktop)'], ['Fax']]) {
    assert.equal(isKnownDriverOnlyPrinter(...names), true, names.join(' '));
  }
  for (const names of [['EPSON TM-T20II'], ['POS-80'], ['Receipt Printer', 'HP'], ['Thermal', 'Brother'], ['BlackCopper 80mm'], ['XP-58'],
    ['Generic / Text Only'], ['Front desk'], ['Star'], ...PRINTER_PROFILES.map((entry) => [entry.label])]) {
    assert.equal(isKnownDriverOnlyPrinter(...names), false, names.join(' '));
  }
});

const OK = 0x0000;
const NOT_FOUND = 0x0406;

/** An answer from CUPS: one printer group per entry of `printers`, as [tag, name, value]. */
function answer(status, printers = []) {
  const sized = (bytes) => [Buffer.from([bytes.length >> 8, bytes.length & 0xff]), bytes];
  const parts = [Buffer.from([2, 0, status >> 8, status & 0xff, 0, 0, 0, 1, 0x01])];
  for (const printer of printers) {
    parts.push(Buffer.from([0x04]));
    for (const [tag, name, value] of printer) {
      const bytes = tag === 0x23 ? Buffer.from([0, 0, 0, value]) : tag === 0x22 ? Buffer.from([value ? 1 : 0]) : Buffer.from(value);
      parts.push(Buffer.from([tag]), ...sized(Buffer.from(name)), ...sized(bytes));
    }
  }
  return Buffer.concat([...parts, Buffer.from([0x03])]);
}

test('a cut-off IPP answer is an error', () => {
  const whole = answer(OK, [[[0x42, 'printer-name', 'Till']]]);
  assert.deepEqual(ipp.parseIppResponse(whole), { status: OK, printers: [{ 'printer-name': ['Till'] }] });
  for (let length = 0; length < whole.length; length++) {
    assert.throws(() => ipp.parseIppResponse(whole.subarray(0, length)), /truncated/, `${length} bytes`);
  }
});

test('the App Store build lists and prints through the CUPS socket', { skip: process.platform !== 'darwin' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipp-'));
  const requests = [];
  let queue = { state: 3, accepting: true };
  const till = [[0x42, 'printer-name', 'Till 1'], [0x45, 'device-uri', 'usb://EPSON/TM-T20II?serial=1'], [0x23, 'printer-state', 3]];
  const office = [[0x42, 'printer-name', 'Office'], [0x45, 'device-uri', 'socket://192.168.1.9:9101'], [0x23, 'printer-state', 5]];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const operation = body.readUInt16BE(2);
      requests.push({ url: req.url, operation, body });
      res.end(operation === 0x4002 ? answer(OK, [till, office])
        : operation === 0x4001 ? answer(OK, [office])
        : operation === 0x0002 ? answer(OK)
        : !queue ? answer(NOT_FOUND)
        : answer(OK, [[[0x23, 'printer-state', queue.state], [0x22, 'printer-is-accepting-jobs', queue.accepting]]]));
    });
  });
  const socketPath = path.join(dir, 'cups.sock');
  await new Promise((resolve) => server.listen(socketPath, resolve));
  const original = ipp.ippEndpoint.socketPath;
  ipp.ippEndpoint.socketPath = socketPath;
  process.env.MAS_BUILD = '1';
  t.after(() => {
    delete process.env.MAS_BUILD;
    ipp.ippEndpoint.socketPath = original;
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.deepEqual((await detectConnectedPrinters()).map((p) => [p.name, p.connectionType, p.status, p.isDefault, p.profile_id, p.port]), [
    ['Till 1', 'usb', 'idle', false, 'epson-tm-t20', undefined], ['Office', 'network', 'offline', true, null, 9101],
  ]);

  requests.length = 0;
  const data = Buffer.from([0x1b, 0x40, 0x00, 0xff]);
  assert.deepEqual(await printViaQueue('Till 1', data), { ok: true });
  assert.deepEqual(requests.map((r) => [r.url, r.operation]), [['/printers/Till%201', 0x000b], ['/printers/Till%201', 0x0002]]);
  const job = requests[1].body;
  assert.deepEqual(job.subarray(-data.length - 1), Buffer.concat([Buffer.from([0x03]), data]));
  for (const text of ['flosalon', 'FloSalon receipt', 'application/vnd.cups-raw', 'ipp://localhost/printers/Till%201']) assert.ok(job.includes(text), text);

  for (const [state, message] of [[null, /No printer with this name/], [{ state: 5, accepting: true }, /stopped/], [{ state: 3, accepting: false }, /not accepting/]]) {
    queue = state;
    requests.length = 0;
    const result = await printViaQueue('Till 1', data);
    assert.equal(result.ok, false);
    assert.match(result.detail, message);
    assert.deepEqual(requests.map((r) => r.operation), [0x000b], 'nothing is sent');
  }
});
