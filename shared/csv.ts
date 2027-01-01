/** `decimals` writes a number with that many, such as a currency's. */
export type CsvCell = string | number | { value: number; decimals: number } | null | undefined;

/** A cell a spreadsheet would read as a formula gets a leading apostrophe, which makes it text. Numbers stay numbers. */
function csvCell(value: CsvCell): string {
  if (typeof value === 'number') return String(value);
  if (value && typeof value === 'object') return value.value.toFixed(value.decimals);
  const text = value ?? '';
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
}

/** With a byte order mark, so that Excel reads every language right. */
export const toCsv = (rows: CsvCell[][]): string =>
  `\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
