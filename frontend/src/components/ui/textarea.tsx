'use client';

import { useRef, type TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';
import { useFieldCheck } from '@/components/ui/field-check';
import { CONTROL } from '@/components/ui/input';

export function Textarea({ className, onChange, ...props }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onBlur' | 'onFocus'>) {
  const own = useRef<HTMLTextAreaElement>(null);
  const check = useFieldCheck(own, props.value);
  return (
    <textarea
      ref={own}
      aria-invalid={check.invalid || undefined}
      aria-describedby={props.id && `${props.id}-note`}
      onInvalid={check.onInvalid}
      className={cn(CONTROL, 'block h-auto px-3 py-2 placeholder:text-muted-foreground', className)}
      {...props}
      onChange={(event) => { check.onChange(); onChange?.(event); }}
      onFocus={check.onFocus}
      onBlur={check.onBlur}
    />
  );
}
