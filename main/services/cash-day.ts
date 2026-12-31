/** The cash drawer (docs/design/money.md 3). */
import type { CashMovement, CashMovementKind } from '../../shared/money-types';
import { getDatabase, now } from '../db';
import { storeContext } from './store-context';

export interface NewCashEntry {
  kind: CashMovementKind;
  amount: number;
  userId: string;
  method?: string;
  categoryId?: number | null;
  note?: string | null;
  payoutId?: number | null;
  clientRequestId?: string | null;
}

/** Money in or out apart from client payments, on the open day if there is one. Call inside a transaction. */
export function addCashEntry(entry: NewCashEntry): CashMovement {
  const db = getDatabase();
  const day = db.prepare("SELECT id FROM cash_days WHERE drawer_id = 'main' AND status = 'open'").get() as { id: number } | undefined;
  const { lastInsertRowid } = db.prepare(`INSERT INTO cash_movements
      (cash_day_id, kind, method, amount, category_id, note, payout_id, business_date, at, user_id, client_request_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    day?.id ?? null, entry.kind, entry.method ?? 'cash', entry.amount, entry.categoryId ?? null, entry.note ?? null, entry.payoutId ?? null,
    storeContext().today, now(), entry.userId, entry.clientRequestId ?? null,
  );
  return db.prepare('SELECT * FROM cash_movements WHERE id = ?').get(lastInsertRowid) as CashMovement;
}
