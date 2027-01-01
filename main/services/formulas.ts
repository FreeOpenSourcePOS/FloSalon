/** Colour formulas (docs/design/repeat-visits.md 1.3). */
import { randomUUID } from 'node:crypto';
import { MAX_FORMULA_LENGTH, type ColourFormula } from '../../shared/client-types';
import { getDatabase, now, withTxn } from '../db';
import { liveClient, refuse } from './client-health';
import { PEOPLE } from './staff';
import { storeContext } from './store-context';
import { object, text } from './visit-draft';
import { fail } from './visit-errors';

const SELECT = `SELECT f.id, f.customer_id, f.appointment_id, f.category_id, f.service_name, f.formula, f.staff_id,
    p.name AS staff_name, f.business_date, f.created_by, f.created_at, f.updated_at
  FROM colour_formulas f LEFT JOIN ${PEOPLE} p ON p.id = f.staff_id`;

/** Newest first. */
export function formulasOf(customerIds: string[]): ColourFormula[] {
  const { today } = storeContext();
  return (getDatabase().prepare(`${SELECT} WHERE f.customer_id IN (SELECT value FROM json_each(?))
    ORDER BY f.business_date DESC, f.created_at DESC, f.rowid DESC`).all(JSON.stringify(customerIds)) as Omit<ColourFormula, 'editable'>[])
    .map((row) => ({ ...row, editable: row.business_date === today }));
}

const readFormula = (id: string) => {
  const row = getDatabase().prepare(`${SELECT} WHERE f.id = ?`).get(id) as Omit<ColourFormula, 'editable'> | undefined;
  return row && { ...row, editable: row.business_date === storeContext().today };
};

/**
 * For each visit, the client's last formula of a category one of its services is in. A formula without a
 * category goes by the service's name.
 */
export function lastFormulas(visits: { id: string; customer_id: string | null; lines: { service_id: string; name: string }[] }[]) {
  const formulas = formulasOf(visits.flatMap((visit) => visit.customer_id ?? []));
  const found = new Map<string, ColourFormula>();
  if (!formulas.length) return found;
  const categories = new Map((getDatabase().prepare('SELECT id, category_id FROM products WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(visits.flatMap((visit) => visit.lines.map((line) => line.service_id)))) as { id: string; category_id: string | null }[])
    .map((row) => [row.id, row.category_id]));
  for (const visit of visits) {
    const own = new Set(visit.lines.flatMap((line) => categories.get(line.service_id) || []));
    const names = new Set(visit.lines.map((line) => line.name));
    const last = formulas.find((formula) => formula.customer_id === visit.customer_id
      && (formula.category_id ? own.has(formula.category_id) : names.has(formula.service_name)));
    if (last) found.set(visit.id, last);
  }
  return found;
}

const required = (value: unknown, name: string, max: number) => text(value, name, max) ?? fail(`${name} is required`);

const known = (table: 'categories' | 'staff', value: unknown, message: string): string | null => {
  if (value === undefined || value === null || value === '') return null;
  return getDatabase().prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(String(value)) ? String(value) : fail(message);
};

export function addFormula(customerId: string, input: unknown, userId: string) {
  const body = object(input);
  const id = randomUUID();
  withTxn(() => {
    liveClient(customerId);
    const db = getDatabase();
    const visit = body.appointment_id || null;
    if (visit && !db.prepare('SELECT 1 FROM appointments WHERE id = ? AND customer_id = ?').get(String(visit), customerId)) {
      fail('Appointment not found');
    }
    // Without a name given, it is the writer's, when they are staff.
    const writer = db.prepare('SELECT 1 FROM staff WHERE id = ?').get(userId) ? userId : null;
    const at = now();
    db.prepare(`INSERT INTO colour_formulas
        (id, customer_id, appointment_id, category_id, service_name, formula, staff_id, business_date, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, customerId, visit, known('categories', body.category_id, 'Category not found'),
      required(body.service_name, 'Service', 200), required(body.formula, 'Formula', MAX_FORMULA_LENGTH),
      body.staff_id === undefined ? writer : known('staff', body.staff_id, 'Staff member not found'),
      storeContext().today, userId, at, at,
    );
  });
  return { formula: readFormula(id)! };
}

/** The same formula written anew for today, for a screen that does not know whose it is. */
export function copyFormula(id: string, input: unknown, userId: string) {
  const source = readFormula(id) ?? fail('Formula not found', 404);
  return addFormula(source.customer_id, {
    service_name: source.service_name, formula: source.formula, category_id: source.category_id,
    appointment_id: object(input).appointment_id,
  }, userId);
}

export function editFormula(id: string, input: unknown) {
  const body = object(input);
  withTxn(() => {
    const formula = readFormula(id) ?? fail('Formula not found', 404);
    if (!formula.editable) refuse('formula_locked', 'A formula can be changed on the day it was written. Write a new one.');
    getDatabase().prepare('UPDATE colour_formulas SET service_name = ?, formula = ?, updated_at = ? WHERE id = ?').run(
      body.service_name === undefined ? formula.service_name : required(body.service_name, 'Service', 200),
      required(body.formula, 'Formula', MAX_FORMULA_LENGTH), now(), id,
    );
  });
  return { formula: readFormula(id)! };
}
