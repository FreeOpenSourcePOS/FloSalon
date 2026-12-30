import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const TONES = {
  neutral: 'bg-[var(--secondary)] text-[var(--secondary-foreground)]',
  accent: 'bg-[var(--accent)] text-[var(--accent-foreground)]',
  success: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
  warning: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  danger: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200',
};

export type Tone = keyof typeof TONES;

export function Badge({ tone = 'neutral', className, children }: { tone?: Tone; className?: string; children: ReactNode }) {
  return <span className={cn('inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', TONES[tone], className)}>{children}</span>;
}
