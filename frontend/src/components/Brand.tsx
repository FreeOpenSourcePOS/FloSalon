import { Scissors } from 'lucide-react';

export function Brand() {
  return (
    <div className="mb-4 flex items-center gap-2.5" dir="ltr">
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--primary)] text-[var(--primary-foreground)]">
        <Scissors className="h-5 w-5" aria-hidden="true" />
      </span>
      <span className="text-xl font-semibold">FloSalon</span>
    </div>
  );
}
