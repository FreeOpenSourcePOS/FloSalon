export const DEFAULT_ACCENT: 'forest';
export const accents: Readonly<Record<'rose' | 'plum' | 'coral' | 'amber' | 'forest' | 'teal', string>>;
export const surfaces: Readonly<Record<'light' | 'dark', readonly string[]>>;
export function contrast(a: string, b: string): number;
export function accentColor(value: unknown): string | null;
export function accentTokens(value: unknown): Record<string, string>;
