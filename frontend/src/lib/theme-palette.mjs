/** Store-wide accent colours. Every text pairing below is computed to reach WCAG AA (4.5:1). */
export const DEFAULT_ACCENT = 'forest';

export const accents = Object.freeze({
  forest: '#2B7550',
  teal: '#0B7A75',
  rose: '#B4325F',
  plum: '#8A3FA0',
  coral: '#C2452D',
  amber: '#A65A00',
});

/** Surfaces accent text sits on. Keep in step with globals.css (checked by contrast-check.mjs). */
export const surfaces = Object.freeze({
  light: ['#FFFFFF', '#FBFCFB', '#F6F8F7', '#F0F3F1'],
  dark: ['#121514', '#191D1B', '#151917', '#242A27'],
});

const AA = 4.5;
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];

const parse = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb) => '#' + rgb.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase();
const mix = (a, b, weight) => a.map((c, i) => Math.round(c * weight + b[i] * (1 - weight)));

function luminance(rgb) {
  const [r, g, b] = rgb.map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

export const contrast = (a, b) => ratio(parse(a), parse(b));

/** Moves a colour toward black or white in small steps until it passes. */
function shift(rgb, toward, passes) {
  let next = rgb;
  for (let weight = 0.98; !passes(next) && weight > 0; weight -= 0.02) next = mix(rgb, toward, weight);
  return passes(next) ? next : toward;
}

/** Accepts a preset key or '#RRGGBB'; null for anything else. */
export function accentColor(value) {
  if (typeof value !== 'string') return null;
  if (Object.prototype.hasOwnProperty.call(accents, value)) return accents[value];
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : null;
}

export function accentTokens(value) {
  const source = parse(accentColor(value) ?? accents[DEFAULT_ACCENT]);
  const whiteText = (rgb) => ratio(WHITE, rgb) >= AA;
  const solid = shift(source, BLACK, whiteText);
  const darkCard = parse(surfaces.dark[1]);
  // Buttons must also stand out from the dark background (3:1) while still carrying white text.
  const darkSolid = shift(shift(solid, WHITE, (rgb) => ratio(rgb, darkCard) >= 3), BLACK, whiteText);
  const tint = mix(source, WHITE, 0.12);
  const darkTint = mix(source, darkCard, 0.24);
  const readableOn = (list) => (rgb) => list.every((surface) => ratio(rgb, surface) >= AA);
  return {
    '--accent-solid': toHex(solid),
    '--accent-hover': toHex(mix(solid, BLACK, 0.84)),
    '--accent-tint': toHex(tint),
    '--accent-text': toHex(shift(solid, BLACK, readableOn([tint, ...surfaces.light.map(parse)]))),
    '--accent-dark-solid': toHex(darkSolid),
    '--accent-dark-hover': toHex(mix(darkSolid, BLACK, 0.84)),
    '--accent-dark-tint': toHex(darkTint),
    '--accent-dark-text': toHex(shift(source, WHITE, readableOn([darkTint, ...surfaces.dark.map(parse)]))),
  };
}
