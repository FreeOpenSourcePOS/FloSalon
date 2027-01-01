export {};

/** What the desktop app answers; `error` is an English message that useApiError can translate. */
type Reply<T> = Promise<Partial<T> & { error?: string; canceled?: boolean }>;

export interface BackupStatus {
  autoEnabled: boolean;
  lastSavedAt: string | null;
  lastAutoAt: string | null;
  autoError: string | null;
}

declare global {
  interface Window {
    /** Present only inside the desktop app (main/preload.ts). */
    electronAPI?: {
      openWhatsAppShare?: (url: string) => Promise<{ success?: boolean }>;
      backup?: {
        status: (token: string) => Reply<BackupStatus>;
        save: (token: string) => Reply<{ path: string }>;
        choose: (token: string) => Reply<{ name: string }>;
        restore: (token: string) => Reply<{ safetyCopy: string }>;
        setAuto: (token: string, enabled: boolean) => Reply<BackupStatus>;
        openFolder: (token: string) => Reply<object>;
        restoreNotice: () => Promise<string | null>;
      };
      /** Returns a function that stops listening. */
      onMenuAction?: (callback: (channel: string) => void) => () => void;
    };
  }
}
