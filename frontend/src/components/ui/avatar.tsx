import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** First letters of the first and last word; whole characters, so Hindi or emoji names stay intact. */
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = (word: string) => [...new Intl.Segmenter().segment(word)][0]?.segment ?? '';
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters.map(first).join('').toUpperCase();
}

export function Avatar({ name, className }: { name: string; className?: string }) {
  return (
    <span aria-hidden="true" className={cn('inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-[0.6875rem] font-semibold text-accent-foreground', className)}>
      {initials(name)}
    </span>
  );
}

/** Avatar and name, with an optional second line, for lists. */
export function Person({ name, note }: { name: string; note?: ReactNode }) {
  return (
    <span className="flex min-w-36 items-center gap-3">
      <Avatar name={name} className="size-8 text-xs" />
      <span className="min-w-0">
        <span className="block font-medium">{name}</span>
        {note && <span className="block text-xs text-muted-foreground">{note}</span>}
      </span>
    </span>
  );
}
