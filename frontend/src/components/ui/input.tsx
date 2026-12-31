'use client';

import { forwardRef, useImperativeHandle, useRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';
import { useFieldCheck } from '@/components/ui/field-check';

/** Shared by inputs and selects, so they line up. */
export const CONTROL =
  'h-9 w-full min-w-0 rounded-lg border border-input bg-card text-sm shadow-xs outline-none transition-[border-color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive aria-invalid:bg-destructive/10 aria-invalid:ring-destructive/25 disabled:cursor-not-allowed disabled:opacity-50';

type InputProps = InputHTMLAttributes<HTMLInputElement> & {
  /** What is wrong with the value, beyond what the control checks by itself. */
  problem?: string;
  /** Show `problem` while typing instead of on leaving the field. */
  early?: boolean;
};

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, problem, early, onChange, onBlur, onFocus, ...props }, ref) => {
    const own = useRef<HTMLInputElement>(null);
    useImperativeHandle(ref, () => own.current!);
    const check = useFieldCheck(own, props.value, problem, early);
    return (
      <input
        ref={own}
        aria-invalid={check.invalid || undefined}
        aria-describedby={props.id && `${props.id}-note`}
        onInvalid={check.onInvalid}
        className={cn(CONTROL, 'px-3 placeholder:text-muted-foreground', className)}
        {...props}
        onChange={(event) => { check.onChange(); onChange?.(event); }}
        onFocus={(event) => { check.onFocus(); onFocus?.(event); }}
        onBlur={(event) => { check.onBlur(event); onBlur?.(event); }}
      />
    );
  }
);
Input.displayName = 'Input';
