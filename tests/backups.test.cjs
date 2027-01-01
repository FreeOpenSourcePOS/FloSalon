const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const electron = require('electron');
const Database = require('better-sqlite3');
const { startApp } = require('./helpers/app.cjs');
const { toV9, seedV10, rowsOfV10 } = require('./helpers/v9.cjs');

// The menu and the Settings card reach the main process through these; the dialogs answer as `pick` says.
const handlers = new Map();
const pick = { save: undefined, open: undefined, asked: 0 };
electron.ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
electron.BrowserWindow = { fromWebContents: () => null };
electron.dialog = {
  showSaveDialog: async () => { pick.asked += 1; return { canceled: !pick.save, filePath: pick.save }; },
  showOpenDialog: async () => { pick.asked += 1; return { canceled: !pick.open, filePaths: pick.open ? [pick.open] : [] }; },
};

const { registerBackupHandlers } = require('../dist/main/backup-ipc');
const backups = require('../dist/main/services/backups');
registerBackupHandlers();

const ipc = (channel, ...args) => handlers.get(channel)({ sender: {} }, ...args);
const NOT_ALLOWED = { error: backups.BACKUP_ERRORS.notAllowed };

async function boot(t) {
  const app = await startApp();
  t.after(() => app.close());
  const folder = path.join(path.dirname(app.db.getDbPath()), 'backups');
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder);
  const file = (name) => path.join(path.dirname(app.db.getDbPath()), name);
  return { app, folder, file };
}

const businessName = (file) => {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare("SELECT value FROM settings WHERE key = 'business_name'").get().value;
  } finally {
    db.close();
  }
};

test('only a signed-in owner can back up or restore', async (t) => {
  const { app, file } = await boot(t);
  const owner = app.token;
  assert.equal((await app.call('POST', '/staff', { name: 'Mira', email: 'mira@example.com', password: 'manager-pass', role: 'manager' })).status, 201);
  const manager = (await app.call('POST', '/auth/login', { identifier: 'mira@example.com', password: 'manager-pass' })).body.access_token;

  pick.save = file('refused.db');
  pick.open = file('refused.db');
  pick.asked = 0;
  for (const token of [undefined, '', 'nonsense', manager]) {
    for (const channel of ['backup:status', 'backup:save', 'backup:choose', 'backup:restore', 'backup:set-auto', 'backup:open-folder']) {
      assert.deepEqual(await ipc(channel, token, false), NOT_ALLOWED, `${channel} ${token}`);
    }
  }
  assert.equal(pick.asked, 0);
  assert.ok(!fs.existsSync(pick.save));
  assert.equal(backups.isAutoBackupEnabled(), true);

  assert.deepEqual(await ipc('backup:save', owner), { path: pick.save });
  assert.equal(businessName(pick.save), 'Test Salon');
  assert.ok((await ipc('backup:status', owner)).lastSavedAt);
});

test('a refused file and a restore that was not chosen change nothing', async (t) => {
  const { app, folder, file } = await boot(t);
  const good = file('good.db');
  await backups.saveBackup(good);
  const altered = (name, sql) => {
    const copy = file(name);
    fs.copyFileSync(good, copy);
    const db = new Database(copy);
    db.exec(sql);
    db.close();
    return copy;
  };
  fs.writeFileSync(file('text.db'), 'not a database');
  const bad = [
    file('text.db'),
    altered('newer.db', "UPDATE _flo_meta SET value = '99' WHERE key = 'schema_version'"),
    altered('other.db', 'DROP TABLE _flo_meta'),
  ];
  app.db.upsertSettings({ business_name: 'Still Here' });

  for (const source of bad) {
    pick.open = source;
    assert.ok((await ipc('backup:choose', app.token)).error, source);
    assert.ok((await ipc('backup:restore', app.token)).error, source);
    assert.ok((await backups.restoreFrom(source)).error, source);
  }
  pick.open = undefined;
  assert.deepEqual(await ipc('backup:choose', app.token), { canceled: true });
  assert.ok((await ipc('backup:restore', app.token)).error);
  assert.equal(app.db.getSettingValue('business_name'), 'Still Here');
  assert.deepEqual(fs.readdirSync(folder), []);

  // The database in use is not a place to save a backup.
  pick.save = app.db.getDbPath();
  assert.deepEqual(await ipc('backup:save', app.token), { error: backups.BACKUP_ERRORS.sameFile });
});

test('a backup restores what was saved, keeps a copy of what was there and signs everyone out', async (t) => {
  const { app, file } = await boot(t);
  const owner = app.token;
  pick.save = file('round-trip.db');
  app.db.upsertSettings({ network_access: '1' });
  await ipc('backup:save', owner);
  app.db.upsertSettings({ business_name: 'Changed Later', backup_auto: 'false', network_access: '0' });

  pick.open = pick.save;
  assert.deepEqual(await ipc('backup:choose', owner), { name: 'round-trip.db' });
  const outcome = await ipc('backup:restore', owner);
  assert.ok(outcome.safetyCopy, JSON.stringify(outcome));
  assert.equal(businessName(outcome.safetyCopy), 'Changed Later');
  assert.equal(app.db.getSettingValue('business_name'), 'Test Salon');
  assert.equal(await ipc('backup:restore-notice'), outcome.safetyCopy);
  // This computer's choice stays.
  assert.equal(backups.isAutoBackupEnabled(), false);
  assert.equal(app.db.getSettingValue('network_access'), '0');

  assert.equal((await app.call('GET', '/auth/me', undefined, owner)).status, 401);
  assert.deepEqual(await ipc('backup:status', owner), NOT_ALLOWED);
  const again = await app.call('POST', '/auth/login', { identifier: 'owner@example.com', password: 'owner-pass' });
  assert.equal(again.status, 200);
  await ipc('backup:status', again.body.access_token);
  assert.equal(await ipc('backup:restore-notice'), null);
});

test('a new backup restores the v10 rows, and one from schema 9 is taken forward', async (t) => {
  const { app, file } = await boot(t);
  const older = file('v9.db');
  await backups.saveBackup(older);
  const copy = new Database(older);
  toV9(copy);
  copy.exec("UPDATE _flo_meta SET value = '9' WHERE key = 'schema_version'");
  copy.close();

  seedV10(app.db.getDatabase());
  const rows = rowsOfV10(app.db.getDatabase());
  const newer = file('v10.db');
  await backups.saveBackup(newer);
  app.db.getDatabase().exec('DELETE FROM prepaid_entries');
  assert.equal((await backups.restoreFrom(newer)).error, undefined);
  assert.deepEqual(rowsOfV10(app.db.getDatabase()), rows);

  assert.equal((await backups.restoreFrom(older)).error, undefined);
  assert.equal(app.db.getSettingValue('schema_version'), String(app.db.SCHEMA_VERSION));
  assert.ok(rowsOfV10(app.db.getDatabase()).every((table) => table.length === 0));
});

test('nothing is restored when the current data cannot be copied', async (t) => {
  const { app, folder, file } = await boot(t);
  const good = file('copy-fails.db');
  await backups.saveBackup(good);
  app.db.upsertSettings({ business_name: 'Still Here' });
  fs.rmSync(folder, { recursive: true, force: true });
  fs.writeFileSync(folder, 'a file where the folder should be');
  t.after(() => fs.rmSync(folder, { force: true }));

  assert.deepEqual(await backups.restoreFrom(good), { error: backups.BACKUP_ERRORS.copyFailed });
  assert.equal(app.db.getSettingValue('business_name'), 'Still Here');
});

test('the daily backup keeps the last seven and shows a failure', async (t) => {
  const { app, folder } = await boot(t);
  const daily = () => fs.readdirSync(folder).filter((name) => name.startsWith('flosalon-daily-')).sort();
  fs.writeFileSync(path.join(folder, 'flosalon-before-restore-old.db'), 'kept');

  for (let day = 1; day <= 9; day += 1) await backups.runAutoBackup(new Date(2027, 0, day, 12));
  assert.deepEqual(daily(), [3, 4, 5, 6, 7, 8, 9].map((day) => `flosalon-daily-2027-01-0${day}.db`));
  assert.ok(fs.existsSync(path.join(folder, 'flosalon-before-restore-old.db')));
  assert.equal(backups.backupStatus().autoError, null);

  // Once a day: the file already made is left as it is.
  app.db.upsertSettings({ business_name: 'Afternoon' });
  await backups.runAutoBackup(new Date(2027, 0, 9, 18));
  assert.equal(businessName(path.join(folder, 'flosalon-daily-2027-01-09.db')), 'Test Salon');

  await backups.setAutoBackup(false);
  await backups.runAutoBackup(new Date(2027, 0, 10, 12));
  assert.equal(daily().at(-1), 'flosalon-daily-2027-01-09.db');

  app.db.upsertSettings({ backup_auto: 'true' });
  // A folder in the way of the file makes the copy fail.
  fs.mkdirSync(path.join(folder, 'flosalon-daily-2027-01-11.db.partial'));
  await backups.runAutoBackup(new Date(2027, 0, 11, 12));
  assert.ok(backups.backupStatus().autoError);
  assert.equal(daily().filter((name) => name.endsWith('01-11.db')).length, 0);

  app.db.getDatabase().exec('DELETE FROM users');
  await backups.runAutoBackup(new Date(2027, 0, 12, 12));
  assert.ok(!daily().includes('flosalon-daily-2027-01-12.db'));
});

test('backup settings are not readable or writable through the settings API', async (t) => {
  const { app } = await boot(t);
  app.db.upsertSettings({ backup_auto: 'false' });
  assert.equal((await app.call('GET', '/settings/backup_auto')).status, 404);
});
