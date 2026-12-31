/** What a new salon starts with. Only first-time signup calls this: a restored or existing database is never seeded. */
import bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { getDatabase, getSettingValue, now } from '../db';
import type { StartingData } from '../../shared/signup';
import { saveAppointment } from './appointments';
import { storeContext } from './store-context';

const CATEGORIES = [
  ['cat-1', 'Hair',     '#EC4899', '✂️', 1],
  ['cat-2', 'Nail',     '#8B5CF6', '💅', 2],
  ['cat-3', 'Facial',   '#F59E0B', '💆', 3],
  ['cat-4', 'Massage',  '#6366F1', '🧘', 4],
  ['cat-5', 'Retail',   '#10B981', '🛒', 5],
];

const PRODUCTS = [
  ['prod-1',  'cat-1', 'Haircut',            350,  30, 'service', 1],
  ['prod-2',  'cat-1', 'Hair Wash & Dry',     250,  20, 'service', 2],
  ['prod-3',  'cat-1', 'Hair Color',         1800,  90, 'service', 3],
  ['prod-4',  'cat-1', 'Hair Straightening', 2500, 120, 'service', 4],
  ['prod-5',  'cat-2', 'Manicure',            400,  45, 'service', 1],
  ['prod-6',  'cat-2', 'Pedicure',            500,  60, 'service', 2],
  ['prod-7',  'cat-3', 'Basic Facial',        600,  60, 'service', 1],
  ['prod-8',  'cat-3', 'Gold Facial',        1800,  75, 'service', 2],
  ['prod-9',  'cat-4', 'Swedish Massage',    1200,  60, 'service', 1],
  ['prod-10', 'cat-4', 'Deep Tissue Massage',1800,  90, 'service', 2],
  ['prod-11', 'cat-5', 'Shampoo (500ml)',     350,   0, 'retail',  1],
  ['prod-12', 'cat-5', 'Conditioner (250ml)', 280,  0, 'retail',  2],
];

const DEMO_STAFF = ['Demo Stylist Anu', 'Demo Stylist Ben'];
const DEMO_CUSTOMERS = ['Demo Customer One', 'Demo Customer Two', 'Demo Customer Three', 'Demo Customer Four'];
/** Day from today, time, staff, customer, service. */
const DEMO_APPOINTMENTS = [
  [0, '10:00', 0, 0, 'prod-1'],
  [0, '11:30', 1, 1, 'prod-5'],
  [0, '14:00', 0, 2, 'prod-7'],
  [1, '10:30', 1, 3, 'prod-9'],
] as const;

function seedCatalog(): void {
  const db = getDatabase();
  const { n } = db.prepare('SELECT (SELECT COUNT(*) FROM categories) + (SELECT COUNT(*) FROM products) AS n').get() as { n: number };
  if (n > 0) return;
  const category = db.prepare('INSERT INTO categories (id, name, color, icon, sort_order) VALUES (?, ?, ?, ?, ?)');
  for (const row of CATEGORIES) category.run(...row);
  const product = db.prepare(`INSERT INTO products (id, category_id, name, price, service_duration_minutes, kind, sort_order, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)`);
  for (const row of PRODUCTS) product.run(...row);
  if ((getSettingValue('country') || 'IN') !== 'IN') return;
  // India pack categories: shampoo is 5%, conditioner is one of the other hair preparations at 18%.
  const setCategory = db.prepare('UPDATE products SET tax_category_id = ? WHERE id = ?');
  setCategory.run('shampoo_oil', 'prod-11');
  setCategory.run('cosmetics', 'prod-12');
}

/** Made-up people and bookings. The staff have no email or phone, so nobody can sign in as them. */
function seedDemoPeople(ownerId: string): void {
  const db = getDatabase();
  const password = bcrypt.hashSync(randomBytes(32).toString('hex'), 10);
  DEMO_STAFF.forEach((name, index) => db
    .prepare("INSERT INTO users (id, name, password, role, is_active, created_at, updated_at) VALUES (?, ?, ?, 'stylist', 1, ?, ?)")
    .run(`demo-staff-${index + 1}`, name, password, now(), now()));
  DEMO_CUSTOMERS.forEach((name, index) => db
    .prepare('INSERT INTO customers (id, name, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(`demo-customer-${index + 1}`, name, 'Sample data, not a real person', now(), now()));
  const today = Date.parse(storeContext().today);
  for (const [day, time, staff, customer, service] of DEMO_APPOINTMENTS) {
    const date = new Date(today + day * 86_400_000).toISOString().slice(0, 10);
    saveAppointment({
      customer_id: `demo-customer-${customer + 1}`,
      staff_id: `demo-staff-${staff + 1}`,
      service_ids: [service],
      starts_at: `${date}T${time}`,
    }, ownerId);
  }
}

/** Call inside the signup transaction, after the regional settings are saved. */
export function seedStartingData(choice: StartingData, ownerId: string): void {
  if (choice === 'empty') return;
  seedCatalog();
  if (choice === 'demo') seedDemoPeople(ownerId);
}
