import { cn } from '@/lib/utils';

/** Stands in for content that is still loading. */
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn('animate-pulse rounded-lg bg-secondary', className)} />;
}
