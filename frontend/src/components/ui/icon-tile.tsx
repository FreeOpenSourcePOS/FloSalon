import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

const COLORS = {
  accent: 'bg-accent text-accent-foreground',
  emerald: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
  blue: 'bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300',
  amber: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  violet: 'bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300',
};

export type TileColor = keyof typeof COLORS;

/** Decorative: the text beside it carries the meaning. */
export function IconTile({ icon: Icon, color, size = 'default' }: { icon: LucideIcon; color: TileColor; size?: 'default' | 'sm' }) {
  return (
    <span aria-hidden="true" className={cn('flex shrink-0 items-center justify-center rounded-xl', size === 'sm' ? 'size-9' : 'size-10', COLORS[color])}>
      <Icon className={size === 'sm' ? 'size-4' : 'size-[1.2rem]'} />
    </span>
  );
}
