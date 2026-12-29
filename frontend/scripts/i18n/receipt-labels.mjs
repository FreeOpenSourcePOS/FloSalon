/** The "receipt" message group of every language, for the server, which prints receipts without the frontend. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const RECEIPT_LABELS_FILE = path.join(root, 'main/printers/receipt-labels.json');

export function receiptLabels(languages) {
  const labels = Object.fromEntries([...languages].sort().map((language) =>
    [language, JSON.parse(readFileSync(path.join(root, `frontend/src/lib/i18n/messages/${language}.json`), 'utf8')).receipt]));
  return `${JSON.stringify(labels, null, 2)}\n`;
}
