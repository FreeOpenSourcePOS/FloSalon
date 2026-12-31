// Boots the compiled API on a free port with a fresh database.
process.env.PORT = process.env.PORT || '0';
const fs = require('node:fs');
const db = require('../../dist/main/db');
const express = require('express');
const { requireAuth } = require('../../dist/main/middleware/auth');
const { registerRoutes } = require('../../dist/main/routes');

// `remoteAddress` stands in for a device elsewhere on the network. Signup still comes from this computer.
async function startApp({ setup = true, country = 'IN', remoteAddress } = {}) {
  // A test file may boot more than once. The path is inside the temporary folder of electron-mock.
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(db.getDbPath() + suffix, { force: true });
  db.initDatabase();
  const app = express();
  app.use(express.json());
  let from = setup ? undefined : remoteAddress;
  app.use((req, _res, next) => { if (from) Object.defineProperty(req.socket, 'remoteAddress', { value: remoteAddress, configurable: true }); next(); });
  app.use(requireAuth);
  registerRoutes(app);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let token = '';
  async function call(method, path, body, as = token) {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(as ? { Authorization: `Bearer ${as}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  if (setup) {
    const res = await call('POST', '/auth/setup/initialize', {
      name: 'Asha', email: 'owner@example.com', phone: country === 'IN' ? '98765 43210' : undefined,
      password: 'owner-pass', business_name: 'Test Salon', country, recovery_pin: '482915', terms_accepted: true,
    });
    // Left open, the server would keep the test process alive.
    if (res.status !== 200) {
      server.close();
      throw new Error(JSON.stringify(res.body));
    }
    token = res.body.access_token;
    from = remoteAddress;
  }
  return {
    db, call, base,
    get token() { return token; },
    close: () => new Promise((resolve) => server.close(() => { db.closeDatabase(); resolve(); })),
  };
}
module.exports = { startApp };
