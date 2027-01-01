/**
 * Builds src/lib/i18n/messages/<language>.json for every language except English, which is written by hand.
 *
 *   npm run i18n:build -- ../../FloCafe/frontend/src/lib/i18n/messages
 *
 * A text comes from scripts/i18n/new/<language>.json when it is there, else from the FloCafe text named in
 * scripts/i18n/reuse.json. A key whose English text equals that of a translated key shares its translation.
 * The "receipt" group also goes to main/printers/receipt-labels.json, from which the server prints.
 *
 * Each folder under messages/ is an area with its own English file, shown under the folder's name. Its texts
 * come from scripts/i18n/new/<area>/<language>.json (keys without the area), else from reuse.json (keys
 * `<area>.<key>`), else from the main file's text for the same English.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECEIPT_LABELS_FILE, receiptLabels } from './i18n/receipt-labels.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const messagesDir = path.join(here, '../src/lib/i18n/messages');
const source = process.argv[2];
if (!source) {
  console.error('Usage: npm run i18n:build -- <path to FloCafe messages folder>');
  process.exit(1);
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const flatten = (tree, prefix = '') => Object.entries(tree).flatMap(([key, value]) =>
  typeof value === 'object' ? flatten(value, `${prefix}${key}.`) : [[prefix + key, value]]);

const english = readJson(path.join(messagesDir, 'en.json'));
const reuse = readJson(path.join(here, 'i18n/reuse.json'));
const languages = readFileSync(path.join(here, '../src/lib/i18n/languages.ts'), 'utf8')
  .match(/messages\/[\w-]+\.json/g).map((file) => file.slice('messages/'.length, -'.json'.length));
const areas = readdirSync(messagesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  .map((entry) => ({ name: entry.name, english: readJson(path.join(messagesDir, entry.name, 'en.json')) }));

const missing = [];
for (const language of languages) {
  if (language === 'en') continue;
  const own = readJson(path.join(here, `i18n/new/${language}.json`));
  const cafe = Object.fromEntries(flatten(readJson(path.join(source, `${language}.json`))));
  const byEnglish = Object.fromEntries(flatten(english).filter(([key]) => own[key]).map(([key, text]) => [text, own[key]]));

  /** Writes one file; `area` is '' for the main one. */
  const build = (tree, area, texts, shared) => {
    const translate = (node, prefix = '') => Object.fromEntries(Object.entries(node).map(([key, value]) => {
      const id = prefix + key;
      if (typeof value === 'object') return [key, translate(value, `${id}.`)];
      const named = area ? `${area}.${id}` : id;
      const text = texts[id] ?? cafe[reuse[named]] ?? shared[value];
      if (!text) missing.push(`${language}: ${named}`);
      return [key, (text ?? value).replace(/Flo ?Cafe/g, 'FloSalon')];
    }));
    const built = translate(tree);
    writeFileSync(path.join(messagesDir, area, `${language}.json`), `${JSON.stringify(built, null, 2)}\n`);
    return built;
  };

  const main = Object.fromEntries(flatten(build(english, '', own, byEnglish)));
  const fromMain = Object.fromEntries(flatten(english).map(([key, text]) => [text, main[key]]));
  for (const area of areas) {
    const file = path.join(here, `i18n/new/${area.name}/${language}.json`);
    build(area.english, area.name, existsSync(file) ? readJson(file) : {}, fromMain);
  }
}

writeFileSync(RECEIPT_LABELS_FILE, receiptLabels(languages));

if (missing.length) {
  console.error(`Not translated, English kept:\n${missing.join('\n')}`);
  process.exit(1);
}
console.log(`Built ${languages.length - 1} languages.`);
