// Turns the current database back into the shape of schema 9, keeping its data, so that migrating can be tested.
// Children first.
const NEW_TABLES = [
  'prepaid_entries', 'prepaid_people', 'prepaid', 'prepaid_plans', 'colour_formulas', 'patch_tests', 'client_health',
];
const NEW_COLUMNS = {
  products: ['sells'],
  categories: ['patch_test_valid_days', 'patch_test_wait_hours'],
  order_items: ['prepaid_id', 'prepaid_group', 'prepaid_cover', 'member_discount'],
  customers: ['erased_at'],
};

function toV9(live) {
  live.pragma('foreign_keys = OFF');
  for (const table of NEW_TABLES) live.exec(`DROP TABLE IF EXISTS ${table}`);
  for (const [table, columns] of Object.entries(NEW_COLUMNS)) {
    const found = live.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name);
    for (const column of columns) if (found.includes(column)) live.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
  live.exec("UPDATE settings SET value = '9' WHERE key = 'schema_version'");
  live.pragma('foreign_keys = ON');
}

/** One row in each table of v10, in a database with the seeded services and no clients. */
function seedV10(live) {
  const at = '2027-01-01T00:00:00.000Z';
  const category = live.prepare('SELECT id FROM categories LIMIT 1').get().id;
  const staff = live.prepare('SELECT id FROM staff LIMIT 1').get().id;
  live.exec(`
    INSERT INTO customers (id, name) VALUES ('c-v10', 'Priya');
    INSERT INTO client_health (customer_id, allergies, updated_at) VALUES ('c-v10', 'PPD', '${at}');
    INSERT INTO patch_tests (id, customer_id, category_id, tested_at, created_at, updated_at)
      VALUES ('t1', 'c-v10', '${category}', '${at}', '${at}', '${at}');
    INSERT INTO colour_formulas (id, customer_id, category_id, service_name, formula, staff_id, business_date, created_at, updated_at)
      VALUES ('f1', 'c-v10', '${category}', 'Root colour', '6.3 + 20 vol', '${staff}', '2027-01-01', '${at}', '${at}');
    INSERT INTO prepaid_plans (id, kind, product_id, name, created_at, updated_at) VALUES ('p1', 'package', 'prod-1', 'Six cuts', '${at}', '${at}');
    INSERT INTO prepaid (id, kind, plan_id, customer_id, name, tax_at, created_at, updated_at)
      VALUES ('h1', 'package', 'p1', 'c-v10', 'Six cuts', 'sale', '${at}', '${at}');
    INSERT INTO prepaid_people VALUES ('h1', 'c-v10');
    INSERT INTO prepaid_entries (prepaid_id, sessions, amount, reason, business_date, at) VALUES ('h1', 6, 600, 'sold', '2027-01-01', '${at}');
  `);
}

const rowsOfV10 = (live) => NEW_TABLES.map((table) => live.prepare(`SELECT * FROM ${table}`).all());

module.exports = { toV9, seedV10, rowsOfV10 };
