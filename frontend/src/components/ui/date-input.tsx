'use client';

import { CalendarDays } from 'lucide-react';
import { useRef, type InputHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';

/** A date or month field whose calendar opens from our own button. */
export function DateInput({ type = 'date', pickerLabel, className, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  type?: 'date' | 'month'; pickerLabel: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const openPicker = () => {
    try {
      input.current?.showPicker();
    } catch {
      input.current?.focus();
    }
  };
  return (
    <div className={cn('relative w-40', className)}>
      <Input ref={input} type={type} className="pe-9 [&::-webkit-calendar-picker-indicator]:hidden" {...props} />
      <button
        type="button"
        onClick={openPicker}
        aria-label={pickerLabel}
        className="absolute inset-y-0 end-0 flex w-9 items-center justify-center rounded-e-lg text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <CalendarDays className="size-4" />
      </button>
    </div>
  );
}
