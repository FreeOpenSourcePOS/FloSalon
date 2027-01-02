import { encodePrintable } from '../../shared/print/text';
import type { CutMode } from './profiles';

export interface Line {
  text: string;
  /** Kept whole at the right edge; the text wraps around it. */
  right?: string;
  bold?: boolean;
  center?: boolean;
  tall?: boolean;
  rule?: '-' | '=';
}

export const DRAWER_KICK = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);

const CUT: Record<CutMode, number[]> = {
  full: [0x1d, 0x56, 0x00],
  partial: [0x1d, 0x56, 0x01],
  none: [],
};

/** Wraps at spaces, and inside a word only when the word alone is too wide. */
export function wrapText(text: string, columns: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (let word of text.split(' ').filter(Boolean)) {
    if (current && current.length + 1 + word.length <= columns) {
      current += ` ${word}`;
      continue;
    }
    if (current) lines.push(current);
    for (; word.length > columns; word = word.slice(columns)) lines.push(word.slice(0, columns));
    current = word;
  }
  if (current || !lines.length) lines.push(current);
  return lines;
}

/** Rows for one line; none is wider than `columns` and nothing is cut off. */
export function layoutLine(line: Line, columns: number): string[] {
  if (line.rule) return [line.rule.repeat(columns)];
  const indent = line.center ? '' : /^ */.exec(line.text)![0];
  const right = line.right ?? '';
  const beside = columns - indent.length - (right ? right.length + 1 : 0);
  // Too little room next to the amount: give the text its own rows.
  if (right && beside < 8) {
    return [...layoutLine({ text: line.text }, columns), ...wrapText(right, columns).map((row) => row.padStart(columns))];
  }
  const rows = wrapText(line.text, beside).map((row) => indent + row);
  if (right) rows.push(rows.pop()!.padEnd(columns - right.length) + right);
  return rows;
}

export interface PrintOptions {
  columns: number;
  latin: boolean;
  cut: CutMode;
  copies?: number;
  openDrawer?: boolean;
  /** Print area in dots (`GS W`), for paper narrower than the printer. */
  areaWidth?: number;
}

/** `image` holds raster commands that print after the lines, before the feed and the cut. */
export function buildEscPos(lines: Line[], options: PrintOptions, image?: Buffer): Buffer {
  const bytes: number[] = [0x1b, 0x40];
  if (options.areaWidth) bytes.push(0x1d, 0x57, options.areaWidth & 0xff, options.areaWidth >> 8);
  if (options.latin) bytes.push(0x1b, 0x74, 0x02);
  for (const line of lines) {
    bytes.push(0x1b, 0x61, line.center ? 1 : 0);
    bytes.push(0x1b, 0x21, (line.bold ? 0x08 : 0) | (line.tall ? 0x10 : 0));
    for (const row of layoutLine(line, options.columns)) bytes.push(...encodePrintable(row), 0x0a);
  }
  const end = Buffer.from([0x1b, 0x64, 0x05, ...CUT[options.cut]]);
  const copy = Buffer.concat([Buffer.from(bytes), ...(image ? [Buffer.from([0x1b, 0x61, 0x00]), image] : []), end]);
  const copies = Array.from({ length: options.copies ?? 1 }, () => copy);
  return Buffer.concat(options.openDrawer ? [...copies, DRAWER_KICK] : copies);
}
