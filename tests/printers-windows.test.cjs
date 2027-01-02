process.env.NODE_ENV = 'test'; // lets the printer code connect to 127.0.0.1
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { powershellArgs, printViaQueue, runProgram } = require('../dist/main/printers/transport');
const { detectConnectedPrinters } = require('../dist/main/printers/detect');

// Adds a real print queue, so only when asked: the store workflow runs this on its own, before the other tests.
const skip = !(process.platform === 'win32' && process.env.WINDOWS_PRINT_TEST);
const powershell = (script) => runProgram('powershell', powershellArgs(`$ErrorActionPreference = 'Stop'\n${script}`), { timeout: 60_000 });

test('an unknown Windows queue gives a clear error', { skip }, async (t) => {
  const start = Date.now();
  const { ok, detail } = await printViaQueue('FloSalon no such queue', Buffer.from('x'));
  t.diagnostic(`first print command: ${Date.now() - start} ms`);
  assert.equal(ok, false);
  assert.match(detail, /cannot open printer 'FloSalon no such queue'/);
  const again = Date.now();
  await printViaQueue('FloSalon no such queue', Buffer.from('x'));
  t.diagnostic(`second print command: ${Date.now() - again} ms`);
});

test('a real Windows queue prints raw bytes, also when Windows calls it offline', { skip }, async (t) => {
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
  // Raw printing does not use the driver, so any that is installed will do.
  const made = await powershell(`Start-Service Spooler
Add-PrinterPort -Name 'FloSalonTest' -PrinterHostAddress '127.0.0.1' -PortNumber ${server.address().port}
try { Add-PrinterDriver -Name 'Generic / Text Only' } catch { }
$drivers = @(Get-PrinterDriver | ForEach-Object { $_.Name } | Sort-Object { $_ -ne 'Generic / Text Only' })
foreach ($driver in $drivers) {
  try { Add-Printer -Name '${name}' -DriverName $driver -PortName 'FloSalonTest'; Write-Output "MADE with $driver"; exit 0 } catch { }
}
Write-Output ('No driver works: ' + ($drivers -join ', '))`);
  t.diagnostic(made.trim());
  if (!made.includes('MADE')) {
    assert.equal(process.arch, 'arm64', made);
    return t.skip(made.trim());
  }
  const arrives = async (data) => {
    for (const end = Date.now() + 20_000; Date.now() < end && !received.includes(data);) await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(received.includes(data), `got ${received.length} of ${data.length} bytes`);
  };

  assert.ok((await detectConnectedPrinters()).some((printer) => printer.name === name && !printer.driver_only));
  const start = Date.now();
  const first = Buffer.from([0x1b, 0x40, ...Buffer.from('online'), 0x00, 0xff, 0x0a]);
  assert.deepEqual(await printViaQueue(name, first), { ok: true });
  t.diagnostic(`print command: ${Date.now() - start} ms`);
  await arrives(first);

  await runProgram('rundll32', ['printui.dll,PrintUIEntry', '/Xs', '/n', name, 'attributes', '+WorkOffline']);
  const second = Buffer.from([0x1b, 0x40, ...Buffer.from('offline'), 0x00, 0xff, 0x0a]);
  const result = await printViaQueue(name, second);
  assert.equal(result.ok, true, result.detail);
  await arrives(second);
});
