import { CURRENCY_ASCII_MAP } from './currency';

/** Code page 850 from 0x80 to 0xFF, the one accented page `latin` printer profiles share. */
const CP850 =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0';

const FOLDED: Readonly<Record<string, string>> = {
  Æ: 'AE', æ: 'ae', Œ: 'OE', œ: 'oe', Ø: 'O', ø: 'o', Ł: 'L', ł: 'l', Đ: 'D', đ: 'd', Ð: 'D', ð: 'd',
  Þ: 'TH', þ: 'th', ß: 'ss', ẞ: 'SS', ı: 'i', Ə: 'E', ə: 'e', Ŋ: 'N', ŋ: 'n', Ħ: 'H', ħ: 'h',
  '‘': "'", '’': "'", '‚': "'", 'ʻ': "'", 'ʼ': "'", '“': '"', '”': '"', '„': '"', '«': '"', '»': '"',
  '‐': '-', '‑': '-', '–': '-', '—': '-', '−': '-', '…': '...', '•': '*', '·': '.', '×': 'x', '⁄': '/',
  '٫': '.', '٬': ',', '٪': '%',
};

const SCRIPTS = [
  'Arabic', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Tamil', 'Telugu', 'Kannada', 'Malayalam',
  'Sinhala', 'Thai', 'Lao', 'Khmer', 'Myanmar', 'Ethiopic', 'Hebrew', 'Greek', 'Cyrillic', 'Armenian',
  'Georgian', 'Han', 'Hiragana', 'Katakana', 'Hangul',
].map((name) => [name, new RegExp(`\\p{Script=${name}}`, 'u')] as const);

/** ASCII value of a decimal digit in any script. Unicode lays each script's digits out from 0 to 9. */
function asciiDigit(character: string): string {
  const folded = character.normalize('NFKC');
  if (/^\d$/.test(folded)) return folded;
  let value = 0;
  while (value < 9 && /\p{Nd}/u.test(String.fromCodePoint(character.codePointAt(0)! - value - 1))) value += 1;
  return String(value);
}

export interface PrintableText {
  text: string;
  /** Scripts (or 'symbols') that were replaced by `?`. Empty when everything prints. */
  unsupported: string[];
}

/**
 * Reduces text to characters the printer has: ASCII, plus code page 850 when `latin`. Accents fall
 * back to the plain letter, currency symbols to a code, and digits of every script to 0-9.
 * Each remaining run becomes one `?` and is reported. One output character is one printed column.
 */
export function toPrintable(value: unknown, latin = false): PrintableText {
  const unsupported = new Set<string>();
  const source = String(value ?? '').normalize('NFC')
    .replace(/[\s\p{Zs}]+/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}\uFE0E\uFE0F]/gu, '')
    .trim();
  let text = '';
  let inRun = false;
  for (const character of source) {
    if (/\p{M}/u.test(character)) continue; // goes with the letter before it
    const printed = printCharacter(character, latin);
    if (printed !== null) {
      text += printed;
      inRun = false;
      continue;
    }
    unsupported.add(SCRIPTS.find(([, pattern]) => pattern.test(character))?.[0] ?? 'symbols');
    if (!inRun) text += '?';
    inRun = true;
  }
  return { text: text.replace(/\?(?: \?)+/g, '?'), unsupported: [...unsupported] };
}

function printCharacter(character: string, latin: boolean): string | null {
  if (character >= ' ' && character <= '~') return character;
  if (latin && CP850.includes(character)) return character;
  if (/\p{Nd}/u.test(character)) return asciiDigit(character);
  // Kept apart from a preceding digit: 1½ must not read as 11/2.
  if (/\p{No}/u.test(character)) {
    const folded = character.normalize('NFKC').replace('⁄', '/');
    if (/^[\d/]+$/.test(folded)) return `(${folded})`;
  }
  if (Object.hasOwn(FOLDED, character)) return FOLDED[character];
  if (Object.hasOwn(CURRENCY_ASCII_MAP, character)) return CURRENCY_ASCII_MAP[character];
  if (/[\p{Script=Latin}\uFF01-\uFF5E]/u.test(character)) {
    const folded = [...character.normalize('NFKD').replace(/\p{M}/gu, '')].map((part) => FOLDED[part] ?? part).join('');
    if (/^[ -~]+$/.test(folded)) return folded;
  }
  return null;
}

/** Encodes text that already went through `toPrintable`. */
export function encodePrintable(text: string): number[] {
  return [...text].map((character) => {
    if (character >= ' ' && character <= '~') return character.charCodeAt(0);
    const index = CP850.indexOf(character);
    return index < 0 ? 0x3f : 0x80 + index;
  });
}
