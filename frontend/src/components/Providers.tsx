'use client';

import { useEffect, type ReactNode } from 'react';
import { Direction } from 'radix-ui';
import { IntlProvider } from 'use-intl';
import { getLanguageDirection, LANGUAGES } from '@/lib/i18n/languages';
import type en from '@/lib/i18n/messages/en.json';
import { useAuthStore } from '@/store/auth';
import { usePrefsStore } from '@/store/prefs';

export default function Providers({ children }: { children: ReactNode }) {
  const { ready, boot, language, messages } = usePrefsStore();
  const timeZone = useAuthStore((state) => state.tenant?.timezone) || 'UTC';

  useEffect(() => {
    void boot();
  }, [boot]);

  if (!ready) return null;
  return (
    <IntlProvider locale={LANGUAGES[language].locale} messages={messages as typeof en} timeZone={timeZone}>
      <Direction.Provider dir={getLanguageDirection(language)}>{children}</Direction.Provider>
    </IntlProvider>
  );
}
