import labels from './receipt-labels.json';
import { toPrintable } from '../../shared/print/text';

export type ReceiptLabels = (typeof labels)['en'];

/** Words of the store's language. Unknown languages get English. */
export function receiptLabels(language: string | undefined): ReceiptLabels {
  return language && Object.hasOwn(labels, language) ? labels[language as keyof typeof labels] : labels.en;
}

/** Words for a text receipt: English when the printer has no letters for the language. */
export function textLabels(language: string | undefined, latin: boolean): ReceiptLabels {
  const own = receiptLabels(language);
  return Object.values(own).some((label) => toPrintable(label, latin).unsupported.length) ? labels.en : own;
}
