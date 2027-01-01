import type { Locale } from './languages';
import type { Messages } from './loader';

declare module 'use-intl' {
  interface AppConfig {
    Messages: Messages;
    Locale: Locale;
  }
}
