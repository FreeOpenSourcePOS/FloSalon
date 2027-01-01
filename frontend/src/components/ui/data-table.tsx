import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';

/** A table in a card, with stand-ins while it loads and a note when it has no rows. Children are its `<tr>`s. */
export function DataTable({ columns, loading, empty, icon, emptyText, label: name, foot, children }: {
  /** `end` lines the heading up with amounts; an empty label is the actions column. */
  columns: { label: string; end?: boolean }[];
  loading: boolean;
  empty: boolean;
  icon: LucideIcon;
  emptyText: string;
  /** Names the scrolling part and lets the keyboard scroll it, for a table with nothing to tab to. */
  label?: string;
  /** A `<tr>` of totals. */
  foot?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="overflow-hidden">
      {loading ? (
        <div className="space-y-3 p-5">{[0, 1, 2, 3, 4].map((row) => <Skeleton key={row} className="h-10" />)}</div>
      ) : empty ? (
        <EmptyState icon={icon} text={emptyText} className="min-h-72" />
      ) : (
        <div
          {...(name ? { tabIndex: 0, role: 'region', 'aria-label': name } : {})}
          className="overflow-x-auto outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50"
        >
          <table className="w-full text-sm [&_td]:px-4 [&_td]:py-2.5 [&_td:first-child]:ps-5 [&_td:last-child]:pe-5 [&_th]:px-4 [&_th]:py-3 [&_th:first-child]:ps-5 [&_th:last-child]:pe-5">
            <thead className="border-b border-border text-xs text-muted-foreground">
              <tr>
                {columns.map(({ label, end }, index) => (
                  label ? <th key={index} className={cn('whitespace-nowrap font-medium', end ? 'text-end' : 'text-start')}>{label}</th> : <td key={index} />
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border [&>tr]:h-14 [&>tr]:transition-colors [&>tr:hover]:bg-secondary/60">{children}</tbody>
            {foot && <tfoot className="border-t border-border font-semibold">{foot}</tfoot>}
          </table>
        </div>
      )}
    </Card>
  );
}
