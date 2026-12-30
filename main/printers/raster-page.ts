import type { Line } from './escpos';

export interface DrawJob {
  lines: Line[];
  /** Printable dots. */
  width: number;
  /** Language of the labels: picks the page direction and the Chinese, Japanese or Korean letter shapes. */
  language: string;
  rtl: boolean;
}

/**
 * Draws lines on a canvas, with Chromium doing letter shaping, font fallback and right-to-left order.
 * It runs inside the hidden window as source text, so it must not use anything from outside itself.
 */
export function drawReceipt({ lines, width, language, rtl }: DrawJob): { width: number; height: number; data: string } {
  const { document } = globalThis as any;
  document.documentElement.lang = language;
  const canvas = document.createElement('canvas');
  document.body.replaceChildren(canvas);
  const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });

  const FONT = 'Arial, "Liberation Sans", "Noto Sans", sans-serif';
  const MARGIN = 2; // letters may lean slightly out of their box
  const COLUMN = 12; // dots of one character of the text receipt
  const inner = width - 2 * MARGIN;
  const rowBytes = Math.ceil(width / 8);
  const rows: Uint8Array[] = [];

  /** Clears the canvas to `height` rows and returns its darkness test. */
  const paint = (canvasWidth: number, height: number, draw: () => void): Uint8Array => {
    canvas.width = canvasWidth;
    canvas.height = height;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvasWidth, height);
    context.fillStyle = '#000';
    context.direction = rtl ? 'rtl' : 'ltr';
    draw();
    const pixels = context.getImageData(0, 0, canvasWidth, height).data;
    const stride = Math.ceil(canvasWidth / 8);
    const bits = new Uint8Array(stride * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < canvasWidth; x += 1) {
        // Above the middle, so thin strokes survive.
        if (pixels[(y * canvasWidth + x) * 4] < 160) bits[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    return bits;
  };

  // A letter without a font looks like an unassigned character: an empty box, or nothing.
  const glyph = (character: string): string =>
    paint(48, 48, () => { context.font = `24px ${FONT}`; context.fillText(character, rtl ? 44 : 4, 34); }).join();
  const letters = new Set(lines.flatMap((line) => [...`${line.text}${line.right ?? ''}`].filter((c) => c > '~' && /[\p{L}\p{N}]/u.test(c))));
  if (letters.size) {
    const box = glyph('\u0378');
    const missing = [...letters].filter((character) => glyph(character) === box);
    if (missing.length) throw new Error(`No installed font has ${missing.slice(0, 5).join(' ')}`);
  }

  const measure = (text: string): number => context.measureText(text).width;
  const words = new Intl.Segmenter(language, { granularity: 'word' });
  const characters = new Intl.Segmenter(language, { granularity: 'grapheme' });

  /** Pieces that stay whole: words, with their punctuation. Scripts without spaces also break between words. */
  const split = (text: string): string[] => {
    const pieces: string[] = [];
    let before: 'space' | 'word' | 'other' = 'space';
    let prefix = '';
    for (const part of text.split(/([\u2066\u2067\u2069])/).filter(Boolean)) {
      if (part === '\u2069') pieces.push((pieces.pop() ?? '') + part);
      else if (part === '\u2066' || part === '\u2067') prefix += part;
      else {
        for (const { segment, isWordLike } of words.segment(part)) {
          const kind = /^\s+$/.test(segment) ? 'space' : isWordLike ? 'word' : 'other';
          const last = pieces.at(-1) ?? '';
          if (kind !== 'space') {
            if (before === 'space') pieces.push(`${last && ' '}${prefix}${segment}`);
            else if ((before === 'word' && kind === 'word') || /[、。，！？；：]$/.test(last)) pieces.push(prefix + segment);
            else pieces.push(pieces.pop() + prefix + segment);
            prefix = '';
          }
          before = kind;
        }
      }
    }
    return pieces;
  };

  const wrap = (text: string, limit: number): string[] => {
    const out: string[] = [];
    let current = '';
    for (const piece of split(text)) {
      if (!current || measure(current + piece) <= limit) current += current ? piece : piece.trimStart();
      else {
        out.push(current);
        current = piece.trimStart();
      }
      while (measure(current) > limit) {
        let head = '';
        for (const { segment } of characters.segment(current)) {
          if (head && measure(head + segment) > limit) break;
          head += segment;
        }
        if (head === current) break;
        out.push(head);
        current = current.slice(head.length);
      }
    }
    if (current || !out.length) out.push(current);
    // A value cut in two keeps its own direction on both rows.
    let open = '';
    return out.map((row) => {
      const whole = open + row;
      open = '';
      for (const character of whole) {
        if (character === '\u2066' || character === '\u2067') open = character;
        else if (character === '\u2069') open = '';
      }
      return open ? `${whole}\u2069` : whole;
    });
  };

  const push = (height: number, draw: () => void): void => {
    const bits = paint(width, height, draw);
    for (let y = 0; y < height; y += 1) rows.push(bits.subarray(y * rowBytes, (y + 1) * rowBytes));
  };

  for (const line of lines) {
    if (line.rule) {
      const strokes = line.rule === '=' ? [8, 13] : [10];
      push(22, () => {
        for (const y of strokes) {
          if (line.rule === '=') context.fillRect(0, y, width, 2);
          else for (let x = 0; x < width; x += COLUMN) context.fillRect(x, y, 7, 2);
        }
      });
      continue;
    }
    const size = line.tall ? 34 : 24;
    const font = `${line.bold ? 700 : 400} ${size}px ${FONT}`;
    context.font = font;
    context.direction = rtl ? 'rtl' : 'ltr';
    const indent = line.center ? 0 : /^ */.exec(line.text)![0].length * COLUMN;
    const right = line.right ?? '';
    const beside = inner - indent - (right ? measure(right) + COLUMN : 0);
    // Too little room next to the amount: it gets its own row, as on a text receipt.
    const stacked = right !== '' && beside < inner / 4;
    const body = wrap(line.text.trim(), stacked ? inner - indent : beside)
      .map((text): { text: string; right: string } => ({ text, right: '' }));
    if (stacked) body.push(...wrap(right, inner).map((part) => ({ text: '', right: part })));
    else body[body.length - 1].right = right;

    for (const row of body) {
      context.font = font;
      const boxes = [context.measureText(row.text), context.measureText(row.right)];
      const above = Math.ceil(Math.max(size * 0.92, ...boxes.map((box) => box.actualBoundingBoxAscent)));
      const below = Math.ceil(Math.max(size * 0.28, ...boxes.map((box) => box.actualBoundingBoxDescent)));
      push(above + below + 2, () => {
        context.font = font;
        const [start, end] = rtl ? [width - MARGIN - indent, MARGIN] : [MARGIN + indent, width - MARGIN];
        context.textAlign = line.center ? 'center' : rtl ? 'right' : 'left';
        context.fillText(row.text, line.center ? width / 2 : start, above + 1);
        context.textAlign = rtl ? 'left' : 'right';
        context.fillText(row.right, end, above + 1);
      });
    }
  }

  let binary = '';
  for (const row of rows) binary += String.fromCharCode(...row);
  return { width, height: rows.length, data: btoa(binary) };
}
