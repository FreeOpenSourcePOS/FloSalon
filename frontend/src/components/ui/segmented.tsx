'use client';

import type { LucideIcon } from 'lucide-react';
import { useId } from 'react';
import { cn } from '@/lib/utils';

/** One choice out of a few, all in view. Native radios, so arrow keys work. */
export function Segmented<T extends string>({ label, value, options, onChange, className }: {
  label: string;
  value: T;
  options: { value: T; label: string; icon?: LucideIcon }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className={cn('inline-flex rounded-xl bg-secondary p-1', className)}>
      {options.map(({ value: option, label: text, icon: Icon }) => (
        <label
          key={option}
          className={cn(
            'relative flex min-h-7 flex-auto cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-center text-sm font-medium transition-all has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50',
            option === value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <input type="radio" name={name} value={option} aria-label={text} checked={option === value} onChange={() => onChange(option)} className="absolute inset-0 cursor-pointer appearance-none outline-none" />
          {Icon && <Icon aria-hidden="true" className="size-4 shrink-0" />}
          <span className="whitespace-nowrap leading-tight">{text}</span>
        </label>
      ))}
    </div>
  );
}
