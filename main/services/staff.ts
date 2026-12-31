/** People of the salon. `staff` is the person; a `users` row with the same id is their sign-in. */
import { getDatabase, now } from '../db';

/**
 * Everyone, in the shape of `users`, to read names from: those with a sign-in from `users`, the others from
 * `staff`. Use as `FROM ${PEOPLE} people`.
 */
export const PEOPLE = `(
  SELECT id, name, email, phone, phone_country_code, role, category_ids, pin, is_active, created_at, updated_at
  FROM users
  UNION ALL
  SELECT id, name, NULL, phone, NULL, 'stylist', category_ids, NULL, left_on IS NULL, created_at, updated_at
  FROM staff WHERE id NOT IN (SELECT id FROM users))`;

/** Copies what was changed on a sign-in to its person. Call after writing the `users` row. */
export function syncStaffFromUser(id: string): void {
  getDatabase().prepare(`
    UPDATE staff SET name = u.name, phone = u.phone, category_ids = u.category_ids,
      does_services = MAX(staff.does_services, u.role = 'stylist'),
      left_on = CASE WHEN u.is_active = 1 THEN NULL ELSE COALESCE(staff.left_on, date('now')) END,
      version = staff.version + 1, updated_at = ?
    FROM users u WHERE u.id = staff.id AND staff.id = ?`).run(now(), id);
}
