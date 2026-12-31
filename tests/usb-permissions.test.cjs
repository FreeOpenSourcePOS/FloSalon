const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerUsbDevicePermissions, isUsbPrinter } = require('../dist/main/usb-device-permissions.js');

const ORIGIN = 'http://localhost:3001';
const withClass = (interfaceClass) => [{ interfaces: [{ alternates: [{ interfaceClass }] }] }];
const printer = (deviceId, extra) => ({
  deviceId, vendorId: 0x04b8, productId: 0x0e15, deviceClass: 0, configurations: withClass(7), ...extra,
});
const storage = { deviceId: 'disk', vendorId: 1, productId: 2, deviceClass: 0, configurations: withClass(8) };

function setup(answer = 0, approvalsFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flosalon-usb-')), 'approvals.json')) {
  let select, check;
  const asked = [];
  const mainFrame = { origin: ORIGIN, processId: 1, routingId: 2 };
  registerUsbDevicePermissions(
    { on: (_name, listener) => { select = listener; }, setDevicePermissionHandler: (handler) => { check = handler; } },
    {
      origin: ORIGIN,
      window: () => ({ webContents: { mainFrame } }),
      approvalsFile,
      ask: async (_window, box) => { asked.push(box); return { response: answer }; },
    },
  );
  return {
    asked, approvalsFile, mainFrame,
    choose: (deviceList, frame = mainFrame) => new Promise((resolve) => select({ preventDefault() {} }, { deviceList, frame }, resolve)),
    allowed: (device, origin = ORIGIN, deviceType = 'usb') => check({ deviceType, origin, device }),
  };
}

test('only USB printer-class devices count', () => {
  assert.ok(isUsbPrinter(printer('a')));
  assert.ok(isUsbPrinter({ deviceClass: 7 }));
  assert.ok(!isUsbPrinter(storage));
  assert.ok(!isUsbPrinter({ deviceClass: 0 }));
});

test('other origins, other windows and non-printers are refused without a prompt', async () => {
  const usb = setup();
  assert.equal(await usb.choose([printer('a')], { ...usb.mainFrame, origin: 'https://example.com' }), undefined);
  assert.equal(await usb.choose([printer('a')], { ...usb.mainFrame, routingId: 9 }), undefined);
  assert.equal(await usb.choose([printer('a')], null), undefined);
  assert.equal(await usb.choose([storage]), undefined);
  assert.equal(usb.asked.length, 0);
});

test('approval is asked once and remembered after a restart', async () => {
  const first = setup();
  assert.equal(first.allowed(printer('a')), false);
  assert.equal(await first.choose([storage, printer('a')]), 'a');
  assert.equal(first.asked.length, 1);

  const next = setup(0, first.approvalsFile);
  // The permission check gets no device ID or classes, and the ID changes on reconnect.
  const seen = { vendorId: 0x04b8, productId: 0x0e15 };
  assert.equal(next.allowed(seen), true);
  assert.equal(next.allowed(seen, 'https://example.com'), false);
  assert.equal(next.allowed(seen, ORIGIN, 'hid'), false);
  assert.equal(next.allowed({ ...seen, serialNumber: 'other' }), false);
  assert.equal(await next.choose([printer('b')]), 'b');
  assert.equal(next.asked.length, 0);
});

test('the user picks between several printers, and cancelling approves nothing', async () => {
  const two = [printer('a', { serialNumber: '1' }), printer('b', { serialNumber: '2' })];
  const picked = setup(1);
  assert.equal(await picked.choose(two), 'b');
  assert.equal(picked.asked[0].buttons.length, 3);
  assert.equal(picked.allowed(two[1]), true);
  assert.equal(picked.allowed(two[0]), false);

  const cancelled = setup(2);
  assert.equal(await cancelled.choose(two), undefined);
  assert.equal(cancelled.allowed(two[0]), false);
  assert.equal(fs.existsSync(cancelled.approvalsFile), false);
});
