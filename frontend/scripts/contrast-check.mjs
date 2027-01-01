/** Fails when text falls below WCAG AA (4.5:1), for every preset and a grid of custom accents. */
import fs from 'node:fs';
import { accents, accentTokens, contrast, DEFAULT_ACCENT, surfaces } from '../src/lib/theme-palette.mjs';

const css = fs.readFileSync(new URL('../src/app/globals.css', import.meta.url), 'utf8');
const block = (selector) =>
  Object.fromEntries(
    [...css.split(`${selector} {`)[1].split('}')[0].matchAll(/(--[\w-]+):\s*(#[0-9A-Fa-f]{6}|var\((--[\w-]+)\))/g)].map(
      ([, name, value, ref]) => [name, ref ? { ref } : value.toUpperCase()],
    ),
  );
const root = block(':root');
const themes = { light: root, dark: { ...root, ...block('.dark') } };

const PAIRS = [
  ['--foreground', '--background'], ['--card-foreground', '--card'], ['--sidebar-foreground', '--sidebar'],
  ['--sidebar-foreground', '--sidebar-accent'], ['--secondary-foreground', '--secondary'],
  ['--muted-foreground', '--background'], ['--muted-foreground', '--card'], ['--muted-foreground', '--sidebar'],
  ['--muted-foreground', '--secondary'], ['--destructive', '--background'], ['--destructive', '--card'], ['--destructive', '--secondary'],
  ['--primary-foreground', '--destructive-solid'],
  ['--primary-foreground', '--primary'], ['--primary-foreground', '--primary-hover'],
  ['--accent-foreground', '--accent'], ['--accent-foreground', '--background'], ['--accent-foreground', '--card'], ['--accent-foreground', '--secondary'],
  ['--sidebar-accent-foreground', '--sidebar-accent'], ['--sidebar-accent-foreground', '--sidebar'],
];

const failures = [];
const expected = accentTokens(DEFAULT_ACCENT);
for (const [name, value] of Object.entries(expected)) {
  if (root[name] !== value) failures.push(`globals.css ${name} is ${root[name]}, the palette gives ${value}`);
}
const actual = (theme) => ['--card', '--background', '--sidebar', '--secondary'].map((name) => themes[theme][name]);
if (actual('light').join() !== surfaces.light.join()) failures.push('light surfaces differ from globals.css');
if (['--background', '--card', '--sidebar', '--secondary'].map((name) => themes.dark[name]).join() !== surfaces.dark.join()) {
  failures.push('dark surfaces differ from globals.css');
}

const grid = ['00', '33', '66', '99', 'CC', 'FF'];
const custom = grid.flatMap((r) => grid.flatMap((g) => grid.map((b) => `#${r}${g}${b}`)));
let lowest = { ratio: 99 };
for (const accent of [...Object.keys(accents), ...custom]) {
  const tokens = accentTokens(accent);
  for (const [mode, theme] of Object.entries(themes)) {
    const resolve = (name) => tokens[name] ?? (theme[name]?.ref ? resolve(theme[name].ref) : theme[name]);
    for (const [text, surface] of PAIRS) {
      const ratio = contrast(resolve(text), resolve(surface));
      if (!(ratio >= 4.5)) failures.push(`${accent} ${mode}: ${text} on ${surface} = ${ratio.toFixed(2)}`);
      if (ratio < lowest.ratio) lowest = { ratio, accent, mode, text, surface };
    }
  }
}

if (failures.length) {
  console.error(failures.slice(0, 40).join('\n'), `\n${failures.length} contrast problem(s)`);
  process.exit(1);
}
console.log(
  `Contrast OK: ${Object.keys(accents).length} presets and ${custom.length} custom colours, light and dark. ` +
    `Lowest ${lowest.ratio.toFixed(2)} (${lowest.accent} ${lowest.mode}, ${lowest.text} on ${lowest.surface}).`,
);
