'use client';

import { useState } from 'react';
import { useFormat } from '@/hooks/useFormat';
import { cn } from '@/lib/utils';

export interface DaySales { date: string; orders: number; sales: number }

/** A round number at or above the highest day, for the top grid line. */
function niceTop(value: number): number {
  if (value <= 0) return 1;
  const unit = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 2.5, 5, 10].map((step) => step * unit).find((step) => step >= value)!;
}

/** Sales per business day: one series, so the card's title names it. */
export function SalesChart({ days, label }: { days: DaySales[]; label: string }) {
  const { money, date } = useFormat();
  const [active, setActive] = useState<number | null>(null);
  const top = niceTop(Math.max(...days.map((day) => day.sales)));
  const shown = active === null ? null : days[active];
  const ticks = days.length > 2 ? [0, Math.floor((days.length - 1) / 2), days.length - 1] : days.map((_, index) => index);

  return (
    <div className="p-5">
      <div className="relative ms-24 h-52" onPointerLeave={() => setActive(null)}>
        {[1, 0.5, 0].map((level) => (
          <div key={level} aria-hidden="true" className="absolute inset-x-0 border-t border-border" style={{ bottom: `${level * 100}%` }}>
            <span className="absolute end-full -translate-y-1/2 truncate pe-3 text-xs tabular-nums text-muted-foreground">{money(top * level)}</span>
          </div>
        ))}
        <div aria-hidden="true" className="absolute inset-0 flex items-end">
          {days.map((day, index) => (
            // The whole column answers to the pointer, not just the bar.
            <div key={day.date} className="flex h-full min-w-0 flex-1 items-end justify-center px-px" onPointerEnter={() => setActive(index)} onPointerDown={() => setActive(index)}>
              <div
                className={cn('w-full max-w-6 rounded-t bg-primary transition-opacity', active !== null && active !== index && 'opacity-40')}
                style={{ height: `${Math.max(0, (day.sales / top) * 100)}%` }}
              />
            </div>
          ))}
        </div>
        {shown && active !== null && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-2 z-10 whitespace-nowrap rounded-lg border border-border bg-card px-3 py-2 text-xs shadow-lg"
            style={active < days.length / 2 ? { insetInlineStart: `${((active + 1) / days.length) * 100}%` } : { insetInlineEnd: `${((days.length - active) / days.length) * 100}%` }}
          >
            <p className="text-sm font-semibold tabular-nums">{money(shown.sales)}</p>
            <p className="text-muted-foreground"><bdi>{date(shown.date)}</bdi></p>
          </div>
        )}
      </div>
      <div aria-hidden="true" className="ms-24 mt-2 flex justify-between text-xs text-muted-foreground">
        {ticks.map((index) => <span key={index}><bdi>{date(days[index].date)}</bdi></span>)}
      </div>
      <table className="sr-only">
        <caption>{label}</caption>
        <tbody>{days.map((day) => <tr key={day.date}><th scope="row">{date(day.date)}</th><td>{money(day.sales)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
