export {};

declare global {
  interface Window {
    /** Present only inside the desktop app (main/preload.ts). */
    electronAPI?: {
      openWhatsAppShare?: (url: string) => Promise<{ success?: boolean }>;
    };
  }
}
