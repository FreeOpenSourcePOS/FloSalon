// Turns the current database back into the shape of schema 7, keeping its data, so that migrating can be tested.
const { toV8 } = require('./v8.cjs');

const NEW_TABLES = [
  'visit_events', 'appointment_services', 'appointments', 'appointment_groups', 'display_tokens',
  'time_blocks', 'shift_changes', 'shift_patterns', 'staff_services', 'resources', 'opening_hours', 'staff',
];

function toV7(live) {
  toV8(live);
  live.pragma('foreign_keys = OFF');
  const appointments = live.prepare(`SELECT a.id, a.customer_id, a.customer_name, a.customer_phone,
      (SELECT staff_id FROM appointment_services l WHERE l.appointment_id = a.id ORDER BY sort_order LIMIT 1) AS staff_id,
      a.starts_at, a.duration_minutes, CASE a.status WHEN 'done' THEN 'completed' ELSE a.status END AS status,
      a.notes, a.order_id, a.created_by, a.created_at, a.updated_at
    FROM appointments a ORDER BY a.rowid`).all();
  const services = live.prepare(`SELECT appointment_id, sort_order, product_id, name, service_minutes AS duration_minutes, price
    FROM appointment_services ORDER BY appointment_id, sort_order`).all();
  // Before v8 everyone was a user.
  live.exec(`INSERT INTO users (id, name, password, role, is_active, created_at, updated_at)
    SELECT id, name, 'no sign-in', 'stylist', left_on IS NULL, created_at, updated_at FROM staff WHERE id NOT IN (SELECT id FROM users)`);
  for (const table of NEW_TABLES) live.exec(`DROP TABLE ${table}`);
  for (const column of ['processing_minutes', 'finishing_minutes', 'cleanup_minutes', 'resource_group']) {
    live.exec(`ALTER TABLE products DROP COLUMN ${column}`);
  }
  live.exec(`
    CREATE TABLE appointments (
      id TEXT PRIMARY KEY,
      customer_id TEXT,
      customer_name TEXT NOT NULL,
      customer_phone TEXT,
      staff_id TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
      status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'arrived', 'completed', 'cancelled', 'no_show')),
      notes TEXT,
      order_id INTEGER,
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (staff_id) REFERENCES users(id),
      FOREIGN KEY (order_id) REFERENCES orders(id)
    );
    CREATE INDEX idx_appointments_start ON appointments(starts_at);
    CREATE INDEX idx_appointments_staff_start ON appointments(staff_id, starts_at);
    CREATE UNIQUE INDEX idx_appointments_order ON appointments(order_id) WHERE order_id IS NOT NULL;
    CREATE TABLE appointment_services (
      appointment_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      product_id TEXT NOT NULL,
      name TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL DEFAULT 0,
      price REAL NOT NULL DEFAULT 0,
      PRIMARY KEY (appointment_id, sort_order),
      FOREIGN KEY (appointment_id) REFERENCES appointments(id)
    );
    UPDATE settings SET value = '7' WHERE key = 'schema_version';
  `);
  const insert = (table, rows) => {
    for (const row of rows) {
      const columns = Object.keys(row);
      live.prepare(`INSERT INTO ${table} (${columns.join()}) VALUES (${columns.map(() => '?').join()})`).run(...Object.values(row));
    }
  };
  insert('appointments', appointments);
  insert('appointment_services', services);
  live.pragma('foreign_keys = ON');
}

module.exports = { toV7 };
