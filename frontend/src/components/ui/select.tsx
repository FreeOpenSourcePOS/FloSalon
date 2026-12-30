import { SelectHTMLAttributes, forwardRef } from 'react';
import { cn } from '@/lib/utils';
import { CONTROL } from '@/components/ui/input';

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, children, ...props }, ref) => (
    <select ref={ref} className={cn(CONTROL, 'truncate ps-3 pe-8', className)} {...props}>
      {children}
    </select>
  )
);
Select.displayName = 'Select';
