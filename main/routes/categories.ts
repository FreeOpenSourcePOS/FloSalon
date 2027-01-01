import { randomUUID } from 'node:crypto';
import { Router, Request, Response } from 'express';
import { getDatabase, now, withTxn } from '../db';

const router = Router();

const PATCH_TEST_LIMITS = { patch_test_valid_days: [1, 3650], patch_test_wait_hours: [0, 720] } as const;

/** The patch test fields that were sent, checked; null clears one. */
function patchTestFields(body: any): { sent: Record<string, number | null> } | { error: string } {
  const sent: Record<string, number | null> = {};
  for (const [field, [least, most]] of Object.entries(PATCH_TEST_LIMITS)) {
    const value = body[field];
    if (value === undefined) continue;
    if (value !== null && !(Number.isInteger(value) && value >= least && value <= most)) {
      return { error: `Enter a whole number from ${least} to ${most}` };
    }
    sent[field] = value;
  }
  return { sent };
}

function savePatchTestFields(id: string, sent: Record<string, number | null>): void {
  for (const [field, value] of Object.entries(sent)) getDatabase().prepare(`UPDATE categories SET ${field} = ? WHERE id = ?`).run(value, id);
}

/** Hidden plan products (`sells`) are not in the catalogue. */
const uses = (kind: '!=' | '=') => `(SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL
  AND p.sells IS NULL AND p.kind ${kind} 'retail')`;

/** Of a name that is to be saved; compared here, as SQLite only ignores the case of English letters. */
function nameProblem(name: unknown, id?: string): { status: number; error: string } | null {
  if (typeof name !== 'string' || !name.trim()) return { status: 400, error: 'Name is required' };
  const key = (text: string) => text.trim().toLocaleLowerCase();
  const rows = getDatabase().prepare('SELECT id, name FROM categories WHERE deleted_at IS NULL').all() as { id: string; name: string }[];
  // A name it already has stays allowed, also where two were saved alike before.
  if (rows.some((row) => row.id === id && key(row.name) === key(name))) return null;
  return rows.some((row) => row.id !== id && key(row.name) === key(name))
    ? { status: 409, error: 'This category already exists.' } : null;
}

const slugOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

router.get('/', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    let query = `SELECT c.*, ${uses('!=')} AS service_count, ${uses('=')} AS product_count FROM categories c WHERE deleted_at IS NULL`;
    const params: any[] = [];

    if (req.query.active === 'true' || req.query.active === '1') {
      query += ' AND is_active = 1';
    }
    if (req.query.root === 'true') {
      query += ' AND parent_id IS NULL';
    }
    if (req.query.parent_id) {
      query += ' AND parent_id = ?';
      params.push(req.query.parent_id);
    }

    query += ' ORDER BY sort_order, name';

    const categories = db.prepare(query).all(...params);

    // Load children for each category
    const categoriesWithChildren = categories.map((cat: any) => {
      const children = db.prepare('SELECT * FROM categories WHERE parent_id = ? AND deleted_at IS NULL ORDER BY sort_order, name').all(cat.id);
      return { ...cat, children };
    });

    res.json({ categories: categoriesWithChildren });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const category = db.prepare('SELECT * FROM categories WHERE id = ? AND deleted_at IS NULL').get(req.params.id);
    if (!category) {
      return res.status(404).json({ error: 'Category not found' });
    }

    const children = db.prepare('SELECT * FROM categories WHERE parent_id = ? AND deleted_at IS NULL ORDER BY sort_order, name').all(req.params.id);
    const products = db.prepare('SELECT * FROM products WHERE category_id = ? AND deleted_at IS NULL').all(req.params.id);

    res.json({ category: { ...category, children, products } });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/', (req: Request, res: Response) => {
  try {
    const { name, description, parent_id, sort_order, is_active, color, icon } = req.body;

    const patchTest = patchTestFields(req.body);
    if ('error' in patchTest) return res.status(400).json(patchTest);

    const db = getDatabase();
    const id = randomUUID();
    const problem = withTxn(() => {
      const found = nameProblem(name);
      if (found) return found;
      db.prepare(`
        INSERT INTO categories (id, name, slug, description, parent_id, sort_order, is_active, color, icon, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, COALESCE(?, (SELECT MAX(sort_order) + 1 FROM categories), 0), ?, ?, ?, ?, ?)
      `).run(id, name.trim(), slugOf(name.trim()), description || null, parent_id || null, sort_order ?? null,
        is_active === undefined || is_active ? 1 : 0, color || null, icon || null, now(), now());
      savePatchTestFields(id, patchTest.sent);
      return null;
    });
    if (problem) return res.status(problem.status).json({ error: problem.error });

    const category = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    res.status(201).json({ category });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

router.put('/:id', (req: Request, res: Response) => {
  try {
    const { name, description, parent_id, sort_order, is_active, color, icon } = req.body;
    const db = getDatabase();
    const id = String(req.params.id);

    const category = db.prepare('SELECT * FROM categories WHERE id = ? AND deleted_at IS NULL').get(id);
    if (!category) {
      return res.status(404).json({ error: 'Category not found' });
    }

    const patchTest = patchTestFields(req.body);
    if ('error' in patchTest) return res.status(400).json(patchTest);

    const renamed = name !== undefined && name !== null;
    const problem = withTxn(() => {
      const found = renamed ? nameProblem(name, id) : null;
      if (found) return found;
      db.prepare(`
        UPDATE categories SET name = COALESCE(?, name), slug = ?, description = COALESCE(?, description),
        parent_id = COALESCE(?, parent_id), sort_order = COALESCE(?, sort_order),
        is_active = COALESCE(?, is_active), color = COALESCE(?, color), icon = COALESCE(?, icon),
        updated_at = ?
        WHERE id = ?
      `).run(renamed ? name.trim() : null, renamed ? slugOf(name.trim()) : (category as any).slug, description, parent_id, sort_order,
        is_active === undefined || is_active === null ? null : is_active ? 1 : 0, color, icon, now(), id);
      savePatchTestFields(id, patchTest.sent);
      return null;
    });
    if (problem) return res.status(problem.status).json({ error: problem.error });

    const updated = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    res.json({ category: updated });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

/** Staff limited to the old category go on doing its services in the new one. */
function moveStaff(from: string, to: string): void {
  const db = getDatabase();
  const rows = db.prepare('SELECT id, category_ids FROM staff WHERE category_ids IS NOT NULL').all() as { id: string; category_ids: string }[];
  for (const row of rows) {
    const ids: string[] = JSON.parse(row.category_ids);
    if (!ids.includes(from)) continue;
    db.prepare('UPDATE staff SET category_ids = ? WHERE id = ?')
      .run(JSON.stringify([...new Set(ids.map((id) => (id === from ? to : id)))]), row.id);
  }
}

/** Refused while services or products use it, unless `?move_to=` says which category takes them. */
router.delete('/:id', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const id = String(req.params.id);
    const live = db.prepare('SELECT 1 FROM categories WHERE id = ? AND deleted_at IS NULL');
    if (!live.get(id)) {
      return res.status(404).json({ error: 'Category not found' });
    }
    const to = typeof req.query.move_to === 'string' ? req.query.move_to : '';
    if (to && (to === id || !live.get(to))) return res.status(400).json({ error: 'Choose another category' });

    const refused = withTxn(() => {
      const items = 'FROM products WHERE category_id = ? AND deleted_at IS NULL AND sells IS NULL';
      if (to) {
        db.prepare(`UPDATE products SET category_id = ?, updated_at = ? WHERE id IN (SELECT id ${items})`).run(to, now(), id);
        moveStaff(id, to);
      } else if (db.prepare(`SELECT 1 ${items}`).get(id)) {
        return true;
      }
      // Soft delete
      db.prepare('UPDATE categories SET deleted_at = ? WHERE id = ?').run(now(), id);
      return false;
    });
    if (refused) {
      return res.status(409).json({ code: 'in_use', error: 'This category is in use. Move what is in it to another category first.' });
    }
    res.json({ message: 'Category deleted' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export const categoryRoutes = router;
