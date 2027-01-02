process.env.NODE_ENV = 'test'; // lets the printer code connect to 127.0.0.1
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { powershellArgs, printViaQueue, runProgram } = require('../dist/main/printers/transport');
const { detectConnectedPrinters } = require('../dist/main/printers/detect');

const windows = process.platform === 'win32';
const powershell = (script) => runProgram('powershell', powershellArgs(`$ErrorActionPreference = 'Stop'\n${script}`), { timeout: 60_000 });

test('an unknown Windows queue gives a clear error', { skip: !windows }, async () => {
  const { ok, detail } = await printViaQueue('FloSalon no such queue', Buffer.from('x'));
  assert.equal(ok, false);
  assert.match(detail, /cannot open printer 'FloSalon no such queue'/);
});

// Adds a real print queue, so only on the build computer.
test('a real Windows queue prints raw bytes, also when Windows calls it offline', { skip: !(windows && process.env.GITHUB_ACTIONS) }, async (t) => {
  let received = Buffer.alloc(0);
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => { received = Buffer.concat([received, chunk]); });
    socket.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const name = 'FloSalon test queue';
  t.after(async () => {
    server.close();
    await powershell(`Remove-Printer -Name '${name}' -ErrorAction SilentlyContinue; Remove-PrinterPort -Name 'FloSalonTest' -ErrorAction SilentlyContinue`).catch(() => {});
  });
  try {
    await powershell(`Start-Service Spooler
Add-PrinterDriver -Name 'Generic / Text Only'
Add-PrinterPort -Name 'FloSalonTest' -PrinterHostAddress '127.0.0.1' -PortNumber ${server.address().port}
Add-Printer -Name '${name}' -DriverName 'Generic / Text Only' -PortName 'FloSalonTest'`);
  } catch (error) {
    return t.skip(`No test queue: ${error.stderr || error.message}`);
  }
  const arrives = async (data) => {
    for (const end = Date.now() + 20_000; Date.now() < end && !received.includes(data);) await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(received.includes(data), `got ${received.length} of ${data.length} bytes`);
  };

  assert.ok((await detectConnectedPrinters()).some((printer) => printer.name === name && !printer.driver_only));
  const first = Buffer.from([0x1b, 0x40, ...Buffer.from('online'), 0x00, 0xff, 0x0a]);
  assert.deepEqual(await printViaQueue(name, first), { ok: true });
  await arrives(first);

  await runProgram('rundll32', ['printui.dll,PrintUIEntry', '/Xs', '/n', name, 'attributes', '+WorkOffline']);
  const second = Buffer.from([0x1b, 0x40, ...Buffer.from('offline'), 0x00, 0xff, 0x0a]);
  const result = await printViaQueue(name, second);
  assert.equal(result.ok, true, result.detail);
  await arrives(second);
});
