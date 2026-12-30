import type { TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';
import { CONTROL } from '@/components/ui/input';

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(CONTROL, 'block h-auto px-3 py-2 placeholder:text-muted-foreground', className)} {...props} />;
}
