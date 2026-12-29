import { create } from 'zustand';
import api from '@/lib/api';
import { PREFS_KEY } from '@/lib/boot-script';
import { getBrowserLanguage } from '@/lib/i18n/browser-language';
import { LANGUAGES, getLanguageDirection, isLanguage, type Language } from '@/lib/i18n/languages';
import { getCachedMessages, loadLocaleMessages, type Messages } from '@/lib/i18n/loader';
import { accentTokens, DEFAULT_ACCENT } from '@/lib/theme-palette.mjs';

export type ThemeMode = 'light' | 'dark' | 'system';

export interface StorePrefs {
  language: Language;
  accent: string;
  mode: ThemeMode;
}

interface PrefsState extends StorePrefs {
  messages: Messages;
  ready: boolean;
  boot: () => Promise<void>;
  apply: (next: { language?: unknown; accent?: unknown; mode?: unknown }) => Promise<void>;
}

const isMode = (value: unknown): value is ThemeMode => value === 'light' || value === 'dark' || value === 'system';
const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

/** Puts the look and language on <html>, and keeps a copy that BOOT_SCRIPT applies before the next first paint. */
function paint({ language, accent, mode }: StorePrefs): void {
  const root = document.documentElement;
  const tokens = accentTokens(accent);
  const lang = LANGUAGES[language].locale;
  const dir = getLanguageDirection(language);
  root.lang = lang;
  root.dir = dir;
  root.classList.toggle('dark', mode === 'dark' || (mode === 'system' && darkQuery().matches));
  for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ language, accent, mode, lang, dir, tokens }));
  } catch {
    // Without storage the look is read from the server on every start.
  }
}

function readSaved(): StorePrefs | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (!saved || !isLanguage(saved.language) || !isMode(saved.mode)) return null;
    return { language: saved.language, accent: String(saved.accent), mode: saved.mode };
  } catch {
    return null;
  }
}

async function readServer() {
  const [{ data: info }, { data: setup }] = await Promise.all([
    api.get('/info', { timeout: 5000 }),
    api.get('/auth/setup/status', { timeout: 5000 }),
  ]);
  // Before setup the store has no language yet, so start in the browser's.
  return {
    language: setup.needsSetup ? getBrowserLanguage() : info.language,
    accent: info.theme_accent,
    mode: info.theme_mode,
  };
}

let latestApply = 0;

export const usePrefsStore = create<PrefsState>((set, get) => ({
  language: 'en',
  accent: DEFAULT_ACCENT,
  mode: 'light',
  messages: getCachedMessages('en')!,
  ready: false,

  boot: async () => {
    darkQuery().addEventListener('change', () => paint(get()));
    const saved = readSaved();
    const server = readServer().then((prefs) => get().apply(prefs)).catch(() => {});
    if (saved) await get().apply(saved).catch(() => {});
    else await server;
    document.documentElement.classList.remove('booting');
    set({ ready: true });
  },

  apply: async (next) => {
    const id = ++latestApply;
    const current = get();
    const prefs: StorePrefs = {
      language: isLanguage(next.language) ? next.language : current.language,
      accent: typeof next.accent === 'string' && next.accent ? next.accent : current.accent,
      mode: isMode(next.mode) ? next.mode : current.mode,
    };
    const messages = await loadLocaleMessages(prefs.language);
    if (id !== latestApply) return;
    paint(prefs);
    set({ ...prefs, messages });
  },
}));
