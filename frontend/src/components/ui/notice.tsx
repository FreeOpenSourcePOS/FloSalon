import { AlertTriangle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { TONES } from '@/components/ui/badge';

/** Something to put right, with room for a button. */
export function Notice({ role, children }: { role?: 'status'; children: ReactNode }) {
  return (
    <div role={role} className={cn('flex flex-wrap items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm', TONES.warning)}>
      <AlertTriangle aria-hidden="true" className="size-4 shrink-0" />
      {children}
    </div>
  );
}
