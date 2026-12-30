import { InputHTMLAttributes, forwardRef } from 'react';
import { cn } from '@/lib/utils';

/** Shared by inputs and selects, so they line up. */
export const CONTROL =
  'h-9 w-full min-w-0 rounded-lg border border-input bg-card text-sm shadow-xs outline-none transition-[border-color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input ref={ref} className={cn(CONTROL, 'px-3 placeholder:text-muted-foreground', className)} {...props} />
  )
);
Input.displayName = 'Input';
