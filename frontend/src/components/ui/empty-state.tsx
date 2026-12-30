import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export function EmptyState({ icon: Icon, text, className }: { icon: LucideIcon; text: string; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground', className)}>
      <span aria-hidden="true" className="flex size-12 items-center justify-center rounded-2xl bg-secondary"><Icon className="size-5" /></span>
      <p>{text}</p>
    </div>
  );
}
