/** Patch tests (docs/design/repeat-visits.md 1.2). The newest record of a category decides. */
import { randomUUID } from 'node:crypto';
import {
  DEFAULT_PATCH_TEST_WAIT_HOURS, PATCH_TEST_RESULTS, type PatchTest, type PatchTestResult, type PatchTestStatus,
  type PatchTestWarning,
} from '../../shared/client-types';
import { businessDateForInstant, dayBoundsInTimezone } from '../../shared/business-date';
import { getDatabase, now, withTxn } from '../db';
import { audit } from './audit';
import { liveClient, needConsent } from './client-health';
import { PEOPLE } from './staff';
import { storeContext } from './store-context';
import { object, text } from './visit-draft';
import { fail } from './visit-errors';

const HOUR_MS = 3_600_000;
/** A clock that runs a little ahead must not refuse a test done just now. */
const SKEW_MS = 5 * 60_000;

const SELECT = `SELECT t.id, t.customer_id, t.category_id, c.name AS category_name, t.tested_at, t.result, t.valid_until, t.note,
    t.recorded_by, p.name AS recorded_by_name, t.created_at, t.updated_at
  FROM patch_tests t JOIN categories c ON c.id = t.category_id LEFT JOIN ${PEOPLE} p ON p.id = t.recorded_by`;

/** Newest first. */
export const patchTestsOf = (customerId: string) => getDatabase()
  .prepare(`${SELECT} WHERE t.customer_id = ? ORDER BY t.tested_at DESC, t.created_at DESC, t.rowid DESC`).all(customerId) as PatchTest[];

const readTest = (id: string) => getDatabase().prepare(`${SELECT} WHERE t.id = ?`).get(id) as PatchTest | undefined;

const dateIn = (ms: number) => {
  const ctx = storeContext();
  return businessDateForInstant({ instant: new Date(ms), timezone: ctx.timezone, startTime: ctx.businessDayStart });
};

/** Of the newest test, for a service at `at` on the business day `date`. */
function stateOf(test: PatchTest | undefined, waitHours: number, at: number, date: string): PatchTestStatus['state'] {
  if (!test) return 'none';
  if (test.result !== 'passed') return test.result;
  if (test.valid_until && date > test.valid_until) return 'expired';
  return at - Date.parse(test.tested_at) < waitHours * HOUR_MS ? 'too_soon' : 'passed';
}

/** Services of one client on one business day (today when left out). */
export interface PatchCheck {
  customerId: string;
  serviceIds: string[];
  date?: string;
}

/**
 * What to warn about for each check, read in a fixed number of queries. A day to come is judged at its start,
 * so that a warning is shown rather than missed.
 */
export function patchWarningsOf(checks: PatchCheck[]): PatchTestWarning[][] {
  if (!checks.length) return [];
  const ctx = storeContext();
  const needing = getDatabase().prepare(`SELECT p.id AS service_id, c.id AS category_id, c.name AS category_name,
      COALESCE(c.patch_test_wait_hours, ${DEFAULT_PATCH_TEST_WAIT_HOURS}) AS wait_hours
    FROM products p JOIN categories c ON c.id = p.category_id
    WHERE p.id IN (SELECT value FROM json_each(?)) AND c.deleted_at IS NULL AND c.patch_test_valid_days > 0`)
    .all(JSON.stringify(checks.flatMap((check) => check.serviceIds))) as Pick<PatchTestWarning, 'service_id' | 'category_id' | 'category_name' | 'wait_hours'>[];
  if (!needing.length) return checks.map(() => []);
  const tests = getDatabase().prepare(`${SELECT} WHERE t.customer_id IN (SELECT value FROM json_each(?))
    ORDER BY t.tested_at DESC, t.created_at DESC, t.rowid DESC`).all(JSON.stringify(checks.map((check) => check.customerId))) as PatchTest[];
  return checks.map(({ customerId, serviceIds, date }) => {
    const day = date ?? ctx.today;
    const at = day === ctx.today ? Date.now()
      : Date.parse(`${dayBoundsInTimezone(day, ctx.timezone, ctx.businessDayStart)[0].replace(' ', 'T')}Z`);
    return needing.filter((service) => serviceIds.includes(service.service_id)).flatMap((service) => {
      const test = tests.find((row) => row.customer_id === customerId && row.category_id === service.category_id);
      const state = stateOf(test, service.wait_hours, at, day);
      return state === 'passed' ? [] : [{ ...service, state, tested_at: test?.tested_at ?? null, valid_until: test?.valid_until ?? null }];
    });
  });
}

export const patchWarnings = (customerId: string, serviceIds: string[], date?: string): PatchTestWarning[] =>
  patchWarningsOf([{ customerId, serviceIds, date }])[0];

/** Where each tested category stands today, for the card. */
export function patchStatus(customerId: string): PatchTestStatus[] {
  const categories = getDatabase().prepare(`SELECT id, COALESCE(patch_test_wait_hours, ${DEFAULT_PATCH_TEST_WAIT_HOURS}) AS wait
    FROM categories WHERE deleted_at IS NULL`).all() as { id: string; wait: number }[];
  const waits = new Map(categories.map((row) => [row.id, row.wait]));
  const today = storeContext().today;
  const newest = new Map<string, PatchTest>();
  for (const test of patchTestsOf(customerId)) if (!newest.has(test.category_id)) newest.set(test.category_id, test);
  return [...newest.values()].filter((test) => waits.has(test.category_id)).map((test) => ({
    category_id: test.category_id, category_name: test.category_name, tested_at: test.tested_at, valid_until: test.valid_until,
    state: stateOf(test, waits.get(test.category_id)!, Date.now(), today),
  }));
}

function readResult(value: unknown): PatchTestResult {
  return PATCH_TEST_RESULTS.includes(value as PatchTestResult) ? value as PatchTestResult : fail('Invalid result');
}

const logRecord = (customerId: string, category: string, userId: string) =>
  audit({ userId, action: 'patch_test.recorded', entity: 'customer', entityId: customerId, after: { category } });

export function recordPatchTest(customerId: string, input: unknown, userId: string) {
  const body = object(input);
  const id = randomUUID();
  withTxn(() => {
    liveClient(customerId);
    needConsent(customerId);
    const category = getDatabase().prepare('SELECT name, patch_test_valid_days AS days FROM categories WHERE id = ? AND deleted_at IS NULL')
      .get(String(body.category_id ?? '')) as { name: string; days: number | null } | undefined;
    if (!category) fail('Category not found');
    if (!category!.days) fail('Services of this category need no patch test');
    const tested = typeof body.tested_at === 'string' ? Date.parse(body.tested_at) : NaN;
    if (Number.isNaN(tested) || tested > Date.now() + SKEW_MS) fail('Enter when the test was done');
    const until = new Date(Date.parse(dateIn(tested)) + category!.days! * 86_400_000).toISOString().slice(0, 10);
    const at = now();
    getDatabase().prepare(`INSERT INTO patch_tests
        (id, customer_id, category_id, tested_at, result, valid_until, note, recorded_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, customerId, body.category_id, new Date(tested).toISOString(), readResult(body.result ?? 'pending'), until,
      text(body.note, 'Note', 500), userId, at, at,
    );
    logRecord(customerId, category!.name, userId);
  });
  return { patch_test: readTest(id)! };
}

export function setPatchTestResult(id: string, input: unknown, userId: string) {
  const body = object(input);
  withTxn(() => {
    const test = readTest(id) ?? fail('Patch test not found', 404);
    liveClient(test.customer_id);
    getDatabase().prepare('UPDATE patch_tests SET result = ?, note = ?, updated_at = ? WHERE id = ?')
      .run(readResult(body.result), body.note === undefined ? test.note : text(body.note, 'Note', 500), now(), id);
    logRecord(test.customer_id, test.category_name, userId);
  });
  return { patch_test: readTest(id)! };
}
