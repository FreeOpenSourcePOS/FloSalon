import type { ReactNode } from 'react';

/** Rows with a bar behind the name, as long as the row's share of the highest one. */
export function RankedList({ rows }: { rows: { key: string; lead?: ReactNode; name: ReactNode; note?: string; amount: number; value: string }[] }) {
  const highest = Math.max(1e-9, ...rows.map((row) => row.amount));
  return (
    <ol className="space-y-3.5 p-5">
      {rows.map((row) => (
        <li key={row.key} className="flex items-center gap-3 text-sm">
          {row.lead}
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 truncate font-medium">{row.name}{row.note && <span className="ms-1.5 text-xs font-normal text-muted-foreground">{row.note}</span>}</span>
              <span className="font-semibold tabular-nums">{row.value}</span>
            </div>
            <div aria-hidden="true" className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary">
              <div className="h-full rounded-full bg-primary" style={{ width: `${Math.max(0, (row.amount / highest) * 100)}%` }} />
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}
