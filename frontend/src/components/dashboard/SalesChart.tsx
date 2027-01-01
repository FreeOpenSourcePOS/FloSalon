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
  // Refunds can take a day below zero; such bars hang from the zero line, on the same scale.
  const highest = Math.max(0, ...days.map((day) => day.sales));
  const lowest = Math.max(0, ...days.map((day) => -day.sales));
  // The shorter side keeps a quarter of the longer, so that the grid labels do not run into each other.
  const bottom = lowest && Math.max(niceTop(lowest), niceTop(highest) / 4);
  const top = highest ? Math.max(niceTop(highest), bottom / 4) : bottom ? 0 : 1;
  const span = top + bottom;
  const levels = bottom ? [...new Set([top, 0, -bottom])] : [top, top / 2, 0];
  const shown = active === null ? null : days[active];
  const ticks = days.length > 2 ? [0, Math.floor((days.length - 1) / 2), days.length - 1] : days.map((_, index) => index);

  return (
    <div className="p-5">
      <div className="relative ms-24 h-52" onPointerLeave={() => setActive(null)}>
        {levels.map((level) => (
          <div key={level} aria-hidden="true" className="absolute inset-x-0 border-t border-border" style={{ bottom: `${((level + bottom) / span) * 100}%` }}>
            <span className="absolute end-full -translate-y-1/2 truncate pe-3 text-xs tabular-nums text-muted-foreground">{money(level)}</span>
          </div>
        ))}
        <div aria-hidden="true" className="absolute inset-0 flex">
          {days.map((day, index) => (
            // The whole column answers to the pointer, not just the bar.
            <div key={day.date} className="relative h-full min-w-0 flex-1" onPointerEnter={() => setActive(index)} onPointerDown={() => setActive(index)}>
              <div
                className={cn('absolute inset-x-px mx-auto max-w-6 bg-primary transition-opacity', day.sales < 0 ? 'rounded-b' : 'rounded-t', active !== null && active !== index && 'opacity-40')}
                style={{ bottom: `${((bottom + Math.min(0, day.sales)) / span) * 100}%`, height: `${(Math.abs(day.sales) / span) * 100}%` }}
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
