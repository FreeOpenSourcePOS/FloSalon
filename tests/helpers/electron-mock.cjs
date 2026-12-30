// Tests run in Electron's Node (for the better-sqlite3 build) without an Electron app, so stub `electron`.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flosalon-test-'));
process.on('exit', () => fs.rmSync(userData, { recursive: true, force: true }));

const electron = {
  app: {
    isPackaged: true,
    getPath: () => userData,
    getVersion: () => require('../../package.json').version,
    getName: () => 'FloSalon',
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (value) => Buffer.from(value, 'utf8'),
    decryptString: (value) => value.toString('utf8'),
  },
  shell: { openExternal: async () => undefined },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'electron' ? electron : load.call(this, request, ...rest);
};
