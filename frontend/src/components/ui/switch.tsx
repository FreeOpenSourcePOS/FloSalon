'use client';

import { Switch as Primitive } from 'radix-ui';
import type { ReactNode } from 'react';

/** Turns a whole feature on or off. Smaller choices inside a form use `Check`. */
export function SwitchRow({ id, label, hint, checked, onChange, disabled }: {
  id: string; label: string; hint?: ReactNode; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean;
}) {
  return (
    <div className="relative flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className="block cursor-pointer text-sm font-medium leading-6">{label}</label>
        {hint && <div id={`${id}_hint`} className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
      </div>
      <Primitive.Root
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-describedby={hint ? `${id}_hint` : undefined}
        className="inline-flex h-6 w-11 shrink-0 items-center rounded-full bg-muted-foreground/70 p-0.5 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary"
      >
        <Primitive.Thumb className="block size-5 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-5 rtl:data-[state=checked]:-translate-x-5" />
      </Primitive.Root>
    </div>
  );
}
