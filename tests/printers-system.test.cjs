process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startApp } = require('./helpers/app.cjs');

// `lp` and `lpstat` are replaced by scripts on PATH; no real print queue is touched.
test('system printer names reach lp as one argument', { skip: process.platform === 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-lp-'));
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}:${oldPath}`;
  const app = await startApp();
  t.after(async () => { process.env.PATH = oldPath; await app.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(dir, 'lp'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${dir}/args"\ncat > "${dir}/data"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'lpstat'), `#!/bin/sh\nif [ "$1" = -v ]; then
echo 'device for Till_1: usb://EPSON/TM-T20II?serial=1'; echo 'device for Net: socket://192.168.1.9:9101'
else echo 'printer Till_1 is idle.  enabled since x'; echo 'printer Net disabled since x -'; echo 'system default destination: Net'; fi\n`, { mode: 0o755 });

  process.env.PWNED = `${dir}/pwned`;
  const evil = 'x"; touch $PWNED; echo "$(touch $PWNED)`touch $PWNED` & | more';
  const made = (await app.call('POST', '/printers', { name: evil, connection_type: 'usb' })).body.printer;
  assert.equal((await app.call('POST', `/printers/${made.id}/test`)).status, 200);
  assert.deepEqual(fs.readFileSync(`${dir}/args`, 'utf8').split('\n').slice(0, -1), ['-d', evil, '-o', 'raw']);
  assert.equal(fs.readFileSync(`${dir}/data`).subarray(0, 2).toString('hex'), '1b40');
  assert.equal(fs.existsSync(`${dir}/pwned`), false);

  await app.call('PUT', `/printers/${made.id}`, { name: 'Reception', usb_device_path: 'Till_1' });
  await app.call('POST', `/printers/${made.id}/test`);
  assert.equal(fs.readFileSync(`${dir}/args`, 'utf8').split('\n')[1], 'Till_1');
  assert.equal((await app.call('GET', `/printers/${made.id}/status`)).body.status, 'unknown');

  const { printers } = (await app.call('GET', '/printers/detect')).body;
  assert.deepEqual(printers.map((p) => [p.name, p.connectionType, p.status, p.isDefault, p.profile_id, p.port]), [
    ['Till_1', 'usb', 'idle', false, 'epson-tm-t20', undefined], ['Net', 'network', 'offline', true, null, 9101],
  ]);
});
