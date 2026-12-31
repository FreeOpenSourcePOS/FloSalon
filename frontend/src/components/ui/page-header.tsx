import type { ReactNode } from 'react';

/** Title of a screen, with its controls at the end. */
export function PageHeader({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-3">
      <div className="me-auto">
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        {note !== undefined && <p className="min-h-5 text-sm text-muted-foreground" aria-live="polite">{note}</p>}
      </div>
      {children}
    </div>
  );
}
