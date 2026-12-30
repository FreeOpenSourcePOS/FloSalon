// Boots the compiled API on a free port with a fresh database.
process.env.PORT = process.env.PORT || '0';
const db = require('../../dist/main/db');
const express = require('express');
const { requireAuth } = require('../../dist/main/middleware/auth');
const { registerRoutes } = require('../../dist/main/routes');

async function startApp({ setup = true, country = 'IN' } = {}) {
  db.initDatabase();
  const app = express();
  app.use(express.json());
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
      password: 'owner-pass', business_name: 'Test Salon', country,
    });
    if (res.status !== 200) throw new Error(JSON.stringify(res.body));
    token = res.body.access_token;
  }
  return {
    db, call, base,
    get token() { return token; },
    close: () => new Promise((resolve) => server.close(() => { db.closeDatabase(); resolve(); })),
  };
}
module.exports = { startApp };
