/** Fails when a language misses a key, has an extra one, has an empty text, or uses other placeholders than English. */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECEIPT_LABELS_FILE, receiptLabels } from './i18n/receipt-labels.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/lib/i18n');
const flatten = (tree, prefix = '') => Object.entries(tree).flatMap(([key, value]) =>
  typeof value === 'object' ? flatten(value, `${prefix}${key}.`) : [[prefix + key, value]]);
const read = (language) => new Map(flatten(JSON.parse(readFileSync(path.join(root, `messages/${language}.json`), 'utf8'))));
const placeholders = (text) => [...new Set(text.match(/\{\w+/g))].sort().join();

const registered = readFileSync(path.join(root, 'languages.ts'), 'utf8')
  .match(/messages\/[\w-]+\.json/g).map((file) => file.slice('messages/'.length, -'.json'.length)).sort();
const files = readdirSync(path.join(root, 'messages')).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5)).sort();

const problems = [];
if (registered.join() !== files.join()) problems.push(`languages.ts lists ${registered.join()} but messages/ holds ${files.join()}`);

const english = read('en');
for (const language of files) {
  const texts = read(language);
  for (const [key, text] of english) {
    const translated = texts.get(key);
    if (translated === undefined) problems.push(`${language}: missing ${key}`);
    else if (typeof translated !== 'string' || !translated.trim()) problems.push(`${language}: empty ${key}`);
    else if (placeholders(translated) !== placeholders(text)) problems.push(`${language}: placeholders differ in ${key}`);
    else if (/flo ?cafe/i.test(translated)) problems.push(`${language}: names FloCafe in ${key}`);
  }
  for (const key of texts.keys()) if (!english.has(key)) problems.push(`${language}: extra ${key}`);
}

if (!problems.length && readFileSync(RECEIPT_LABELS_FILE, 'utf8').replace(/\r\n/g, '\n') !== receiptLabels(registered)) {
  problems.push('main/printers/receipt-labels.json is out of date: run i18n:build');
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Translations OK: ${files.length} languages, ${english.size} texts each.`);
