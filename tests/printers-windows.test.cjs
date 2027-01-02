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
  const arrives = async (data, seconds) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end && !received.includes(data);) await new Promise((resolve) => setTimeout(resolve, 200));
    return received.includes(data);
  };
  const drivers = (await powershell(`Start-Service Spooler
Add-PrinterPort -Name 'FloSalonTest' -PrinterHostAddress '127.0.0.1' -PortNumber ${server.address().port}
try { Add-PrinterDriver -Name 'Generic / Text Only' } catch { }
Get-PrinterDriver | ForEach-Object { $_.Name } | Sort-Object { $_ -ne 'Generic / Text Only' }`)).split(/\r?\n/).filter(Boolean);

  // Windows for ARM has no generic driver, and some others never send to a network port.
  const first = Buffer.from([0x1b, 0x40, ...Buffer.from('online'), 0x00, 0xff, 0x0a]);
  let printed = false;
  let usable;
  const makeQueue = (driver) => powershell(`Remove-Printer -Name '${name}' -ErrorAction SilentlyContinue
Add-Printer -Name '${name}' -DriverName '${driver}' -PortName 'FloSalonTest'`);
  for (const driver of drivers) {
    const made = await makeQueue(driver).then(() => true, () => false);
    if (!made) { t.diagnostic(`${driver}: no queue`); continue; }
    usable ??= driver;
    assert.ok((await detectConnectedPrinters()).some((printer) => printer.name === name));
    const start = Date.now();
    const result = await printViaQueue(name, first);
    const took = Date.now() - start;
    printed = result.ok && await arrives(first, 10);
    t.diagnostic(`${driver}: ${JSON.stringify(result)} in ${took} ms, ${printed ? 'arrived' : 'did not arrive'}`);
    if (printed) break;
  }
  assert.ok(usable, 'no driver makes a queue');
  if (!printed) {
    assert.equal(process.arch, 'arm64', 'no driver prints');
    await makeQueue(usable); // the last driver tried may have left none
  }

  await runProgram('rundll32', ['printui.dll,PrintUIEntry', '/Xs', '/n', name, 'attributes', '+WorkOffline']);
  const second = Buffer.from([0x1b, 0x40, ...Buffer.from('offline'), 0x00, 0xff, 0x0a]);
  const result = await printViaQueue(name, second);
  assert.equal(result.ok, true, result.detail);
  assert.ok(await arrives(second, 20), 'the offline print did not arrive');
});
