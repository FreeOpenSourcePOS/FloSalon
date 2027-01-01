'use client';

/**
 * One column: its grey time, its blocks and, when they are here, the keyboard cursor and the ghost of move
 * mode. Columns and blocks are memoised: neither the cursor nor a drag draws the other blocks again.
 */
import { memo, useEffect, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { Span } from '@shared/calendar';
import { Avatar } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';
import type { Column, Item, Shade } from './model';
import { SeriesTag, useSeriesWords } from './repeat/SeriesTag';
import { STATUS_ICONS, stageKey, useWallTime } from './status';

/** Height of one minute. */
export const PX = 1.5;
export const HEAD_PX = 48;

const HATCH = 'repeating-linear-gradient(45deg, var(--card) 0 4px, transparent 4px 8px)';
const STRIPES = 'repeating-linear-gradient(0deg, var(--input) 0 2px, transparent 2px 6px)';
const SHADE_TEXT = { break: 'break', leave: 'leave', closed: 'closedDay', blocked: 'blocked' } as const;

const Block = memo(function Block({ item, selected, staffName }: { item: Item; selected: boolean; staffName: boolean }) {
  const t = useTranslations('calendar');
  const ts = useTranslations('staff');
  const th = useTranslations('schedule');
  const time = useWallTime();
  const { visit, line, colour } = item;
  const tcl = useTranslations('clients');
  const seriesWords = useSeriesWords();
  const Icon = STATUS_ICONS[visit.visit_status];
  const status = t(stageKey(visit.visit_status, visit.stage));
  const scale = (min: number) => min * PX;
  const from = time(line.local_start!);
  const person = line.staff_name ?? ts('needsPerson');
  const label = [
    from, visit.customer_name, line.name, person, status,
    line.requested ? t('requested') : '', visit.needs_attention ? t('needsAttention') : '',
    visit.client_alert ? tcl('hasAlert') : '',
    visit.series ? seriesWords(visit.series).label : '',
  ].filter(Boolean).join(', ');

  return (
    <div
      id={`line-${line.id}`}
      data-line={line.id}
      role="button"
      tabIndex={-1}
      aria-label={label}
      aria-pressed={selected}
      title={label}
      className={cn('group absolute select-none px-px', item.movable ? 'cursor-grab' : 'cursor-pointer')}
      style={{
        top: scale(item.start),
        height: scale(item.cleanupEnd - item.start),
        insetInlineStart: `${(item.lane / item.lanes) * 100}%`,
        width: `${100 / item.lanes}%`,
      }}
    >
      <div
        className={cn(
          'relative overflow-hidden rounded-md border-s-4 text-xs leading-4 text-foreground shadow-xs',
          selected ? 'ring-2 ring-ring' : 'ring-1 ring-card',
          visit.visit_status === 'done' && 'opacity-70',
        )}
        style={{
          height: scale(item.end - item.start),
          borderInlineStartColor: colour,
          background: `color-mix(in srgb, ${colour} 16%, var(--card))`,
        }}
      >
        {item.free && (
          <div
            aria-hidden="true"
            title={th('freePart')}
            className="absolute inset-x-0"
            style={{ top: scale(item.free.start), height: scale(item.free.end - item.free.start), background: HATCH }}
          />
        )}
        {/* A line that does not fit wraps out of sight instead of being cut in half. */}
        <div className="relative mx-1.5 flex h-full flex-col flex-wrap content-start overflow-hidden py-0.5">
          <span className="flex w-full items-center gap-1">
            <Icon aria-hidden="true" className="size-3 shrink-0" />
            {visit.client_alert && <TriangleAlert aria-hidden="true" className="size-3 shrink-0 text-amber-700 dark:text-amber-300" />}
            <span className="truncate font-semibold">{visit.customer_name}</span>
            {line.requested && <span aria-hidden="true" className="shrink-0 font-bold">R</span>}
            <SeriesTag series={visit.series} compact={item.lanes > 1} className="ms-auto" />
          </span>
          {visit.needs_attention && <span className="w-full truncate font-semibold text-destructive">{t('needsAttention')}</span>}
          <span className="w-full truncate"><bdi>{from}</bdi> · {line.name}</span>
          <span className="w-full truncate text-muted-foreground">{status}{staffName && ` · ${person}`}</span>
        </div>
        {item.movable && visit.lines.length > 1 && (
          <span
            data-grab="visit"
            aria-hidden="true"
            title={t('wholeVisit')}
            className="absolute end-0 top-0 cursor-move rounded-es-md bg-card/80 px-1 opacity-0 group-hover:opacity-100"
          >
            ⠿
          </span>
        )}
        {item.movable && (
          <span
            data-grab="length"
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize group-hover:bg-foreground/20"
          />
        )}
      </div>
      {item.cleanupEnd > item.end && (
        <div aria-hidden="true" title={th('cleanupPart')} className="mx-0.5 rounded-b" style={{ height: scale(item.cleanupEnd - item.end), background: STRIPES }} />
      )}
    </div>
  );
});

function ShadeBox({ shade, top }: { shade: Shade; top: number }) {
  const t = useTranslations('schedule');
  return (
    <div
      className="absolute inset-x-0 overflow-hidden border-y border-border bg-secondary px-2 text-xs text-muted-foreground"
      style={{
        top: (shade.start - top) * PX,
        height: (shade.end - shade.start) * PX,
        ...(shade.kind === 'break' ? {} : { backgroundImage: HATCH }),
      }}
    >
      <span className="rounded bg-secondary px-1">{t(SHADE_TEXT[shade.kind])}{shade.reason && ` · ${shade.reason}`}</span>
    </div>
  );
}

/** The line across today at the time it is now. */
function Now({ column, range }: { column: Column; range: Span }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const min = column.scale.toMin(now);
  if (min < range.start || min >= range.end) return null;
  return (
    <div aria-hidden="true" data-now="" className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-primary" style={{ top: (min - range.start) * PX }}>
      <span className="absolute -top-1.5 start-0 size-2.5 rounded-full bg-primary" />
    </div>
  );
}

export interface Mark {
  start: number;
  length: number;
}

export const GridColumn = memo(function GridColumn({ column, index, range, selected, cursor, ghost, today, staffNames }: {
  column: Column;
  index: number;
  range: Span;
  selected: string | null;
  cursor: number | null;
  ghost: Mark | null;
  today: boolean;
  staffNames: boolean;
}) {
  const scroll = (element: HTMLDivElement | null) => element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const box = (mark: Mark) => ({ top: (mark.start - range.start) * PX, height: mark.length * PX });
  return (
    <div role="group" aria-label={column.title} className="min-w-40 flex-1 border-e border-border last:border-e-0">
      <div className="sticky top-0 z-20 flex items-center gap-2 border-b border-border bg-card px-3 text-sm font-semibold" style={{ height: HEAD_PX }}>
        {column.person && <Avatar name={column.title} />}
        <span className="min-w-0 truncate">{column.title}</span>
        {column.dot && <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ background: column.dot }} />}
      </div>
      <div
        data-column={index}
        className="relative overflow-hidden"
        style={{ height: (range.end - range.start) * PX, backgroundImage: `repeating-linear-gradient(to bottom, var(--border) 0 1px, transparent 1px ${60 * PX}px)` }}
      >
        {column.off.map((part) => (
          <div key={part.start} className="absolute inset-x-0 bg-muted-foreground/10" style={{ top: (part.start - range.start) * PX, height: (part.end - part.start) * PX }} />
        ))}
        {column.shades.map((shade, at) => <ShadeBox key={at} shade={shade} top={range.start} />)}
        {today && <Now column={column} range={range} />}
        {/* Blocks are placed from the column's zero, so that a longer range moves them all together. */}
        <div className="absolute inset-x-0" style={{ top: -range.start * PX }}>
          {column.items.map((item) => <Block key={item.id} item={item} selected={item.id === selected} staffName={staffNames} />)}
        </div>
        {cursor !== null && (
          <div ref={scroll} className="pointer-events-none absolute inset-x-1 scroll-mt-14 rounded-md border-2 border-dashed border-ring" style={box({ start: cursor, length: 15 })} />
        )}
        {ghost && (
          <div ref={scroll} className="pointer-events-none absolute inset-x-1 z-10 scroll-mt-14 rounded-md border-2 border-primary bg-primary/20" style={box(ghost)} />
        )}
      </div>
    </div>
  );
});
