import en from './messages/en.json';
import enCategories from './messages/categories/en.json';
import enClients from './messages/clients/en.json';
import enDaily from './messages/daily/en.json';
import enMyDay from './messages/myday/en.json';
import enPrepaid from './messages/prepaid/en.json';
import enRepeat from './messages/repeat/en.json';
import enReports from './messages/reports/en.json';
import enSell from './messages/sell/en.json';
import enStock from './messages/stock/en.json';
import { LANGUAGES, type Language } from './languages';

/** The main file, and one file per area under the area's name. */
export type Messages = typeof en & {
  categories: typeof enCategories; daily: typeof enDaily; clients: typeof enClients; sell: typeof enSell; prepaid: typeof enPrepaid;
  repeat: typeof enRepeat; reports: typeof enReports; myday: typeof enMyDay; stock: typeof enStock;
};

/** Shared locale message loader and cache with bundled English cold-boot
 * fallback and deduplicated in-flight dynamic chunk fetches. */
const messageCache = new Map<Language, Messages>();
const inFlightPromises = new Map<Language, Promise<Messages>>();

messageCache.set('en', { ...en, categories: enCategories, daily: enDaily, clients: enClients, sell: enSell, prepaid: enPrepaid, repeat: enRepeat, reports: enReports, myday: enMyDay, stock: enStock });

/** All of a language's files, so that no screen shows keys while an area is on its way. */
async function loadAll(lang: Language): Promise<Messages> {
  const files = await Promise.all([
    LANGUAGES[lang].load(),
    import(`./messages/categories/${lang}.json`),
    import(`./messages/daily/${lang}.json`),
    import(`./messages/clients/${lang}.json`),
    import(`./messages/sell/${lang}.json`),
    import(`./messages/prepaid/${lang}.json`),
    import(`./messages/repeat/${lang}.json`),
    import(`./messages/reports/${lang}.json`),
    import(`./messages/myday/${lang}.json`),
    import(`./messages/stock/${lang}.json`),
  ]);
  const [main, categories, daily, clients, sell, prepaid, repeat, reports, myday, stock] = files.map((file) => file.default ?? file);
  return { ...main, categories, daily, clients, sell, prepaid, repeat, reports, myday, stock } as Messages;
}

/** Synchronously cached messages for a language (undefined until loaded). */
export function getCachedMessages(lang: Language): Messages | undefined {
  return messageCache.get(lang);
}

/** True when a language's messages are available synchronously. */
export function isLocaleLoaded(lang: Language): boolean {
  return messageCache.has(lang);
}

/** Loads and caches messages for a language, deduplicating in-flight
 * requests and falling back to English for unknown locales. */
export function loadLocaleMessages(lang: Language): Promise<Messages> {
  const cached = messageCache.get(lang);
  if (cached) return Promise.resolve(cached);

  const inFlight = inFlightPromises.get(lang);
  if (inFlight) return inFlight;

  const promise = loadAll(lang in LANGUAGES ? lang : 'en').then((messages) => {
    messageCache.set(lang, messages);
    inFlightPromises.delete(lang);
    return messages;
  });
  promise.catch(() => {
    inFlightPromises.delete(lang);
  });

  inFlightPromises.set(lang, promise);
  return promise;
}
