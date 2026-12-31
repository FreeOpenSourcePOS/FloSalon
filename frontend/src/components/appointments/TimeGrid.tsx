'use client';

/**
 * The day, week or room grid: a sticky time axis and column heads, click a free slot to book, drag, and the
 * same by keyboard. Blocks are reached with the arrows; the grid keeps the focus and says where it is.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useTranslations } from 'use-intl';
import { cursorStep, gridKey, moveStep, SNAP, type Cursor, type Ghost } from '@shared/calendar';
import { GridColumn, HEAD_PX, PX } from './GridColumn';
import type { Grid, Item } from './model';
import { useWallTime } from './status';
import { useDrag, type Drop } from './useDrag';

interface Moving extends Ghost {
  item: Item;
  from: number;
  wholeVisit: boolean;
}

export function TimeGrid({ grid, today, scrollKey, selected, staffNames, onOpen, onSlot, onDrop }: {
  grid: Grid;
  today: string;
  /** A new one scrolls to now, or to the first booking. */
  scrollKey: string;
  /** The line of the visit that is open. */
  selected: string | null;
  staffNames: boolean;
  onOpen: (item: Item) => void;
  /** A free time was chosen. Without it nothing can be booked here. */
  onSlot?: (column: number, min: number) => void;
  onDrop: (drop: Drop) => void;
}) {
  const t = useTranslations('calendar');
  const time = useWallTime();
  const { columns, range } = grid;
  const scroller = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const scrolled = useRef('');
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [moving, setMoving] = useState<Moving | null>(null);

  // Once a visit is open, the marked free time has done its work.
  useEffect(() => {
    if (selected) setCursor((old) => (old?.id ? old : null));
  }, [selected]);

  const at = (column: number, min: number) => time(columns[column].scale.toLocal(min));
  const { begin, dragged } = useDrag({
    grid, scroller, ghost, onDrop,
    label: (column, start, length) => `${columns[column].title} · ${at(column, start)} – ${at(column, start + length)}`,
  });

  useLayoutEffect(() => {
    if (scrolled.current === scrollKey || !columns.length || !scroller.current) return;
    scrolled.current = scrollKey;
    const current = columns.find((column) => column.date === today);
    const now = current?.scale.toMin(Date.now());
    const starts = columns.flatMap((column) => column.items.map((item) => item.start));
    const target = now !== undefined && now > range.start && now < range.end ? now - 45
      : starts.length ? Math.min(...starts) : range.start;
    scroller.current.scrollTop = (target - range.start) * PX - 8;
    setCursor(null);
    setMoving(null);
  }, [scrollKey, columns, range, today]);

  const itemAt = (place: Cursor | null) => (place?.id ? columns[place.col]?.items.find((item) => item.id === place.id) : undefined);

  function click(event: MouseEvent) {
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    const target = event.target as HTMLElement;
    const body = target.closest<HTMLElement>('[data-column]');
    if (!body) return;
    const col = Number(body.dataset.column);
    const item = columns[col].items.find((one) => one.id === target.closest<HTMLElement>('[data-line]')?.dataset.line);
    if (item) {
      setCursor({ col, min: item.start, id: item.id });
      onOpen(item);
    } else if (onSlot) {
      const min = Math.floor(((event.clientY - body.getBoundingClientRect().top) / PX + range.start) / SNAP) * SNAP;
      setCursor({ col, min });
      onSlot(col, min);
    }
  }

  function keyDown(event: KeyboardEvent) {
    const key = gridKey(event.key, document.documentElement.dir === 'rtl');
    if (!key || event.ctrlKey || event.metaKey || event.altKey || !columns.length) return;
    const done = () => { event.preventDefault(); event.stopPropagation(); };

    if (moving) {
      done();
      if (key === 'cancel') setMoving(null);
      else if (key === 'open') {
        setMoving(null);
        onDrop({ item: moving.item, from: moving.from, to: moving.col, start: moving.start, length: moving.length, wholeVisit: moving.wholeVisit });
      } else if (key !== 'move') setMoving({ ...moving, ...moveStep(moving, key, columns.length, range) });
      return;
    }
    const item = itemAt(cursor);
    if (key === 'cancel') {
      if (!cursor) return;
      setCursor(null);
    } else if (key === 'open') {
      if (!cursor) return;
      done();
      if (item) onOpen(item);
      else onSlot?.(Math.min(cursor.col, columns.length - 1), cursor.min);
    } else if (key === 'move') {
      if (!cursor || !item?.movable) return;
      done();
      setMoving({ item, from: cursor.col, col: cursor.col, start: item.start, length: item.end - item.start, wholeVisit: event.shiftKey });
    } else if (key !== 'longer' && key !== 'shorter') {
      done();
      const first = columns[0].items[0];
      setCursor(cursor
        ? cursorStep(cursor, key, columns.map((column) => column.items), range)
        : first ? { col: 0, min: first.start, id: first.id } : { col: 0, min: range.start });
    }
  }

  const place = moving ?? cursor;
  const column = place && columns[Math.min(place.col, columns.length - 1)];
  const current = itemAt(cursor);
  const spoken = !column ? ''
    : moving ? `${t('moving')} ${column.title}, ${at(moving.col, moving.start)} – ${at(moving.col, moving.start + moving.length)}`
    : current ? `${column.title}, ${at(cursor!.col, current.start)}, ${current.visit.customer_name}, ${current.line.name}`
    : `${column.title}, ${t('free', { time: at(Math.min(cursor!.col, columns.length - 1), cursor!.min) })}`;
  const hours = Array.from({ length: (range.end - range.start) / 60 }, (_, hour) => range.start + hour * 60);

  return (
    <div
      ref={scroller}
      role="application"
      aria-label={t('grid')}
      aria-activedescendant={current && !moving ? `line-${current.id}` : undefined}
      tabIndex={0}
      onClick={click}
      onPointerDown={begin}
      onKeyDown={keyDown}
      className="relative min-h-0 flex-1 overflow-auto rounded-2xl border border-border bg-card shadow-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <div className="flex w-full min-w-max">
        <div className="sticky start-0 z-30 w-20 shrink-0 border-e border-border bg-card">
          <div className="sticky top-0 z-10 border-b border-border bg-card" style={{ height: HEAD_PX }} />
          <div className="relative" style={{ height: (range.end - range.start) * PX }}>
            {columns.length > 0 && hours.map((min) => (
              <div key={min} className="absolute inset-x-0 whitespace-nowrap px-2 pt-1 text-xs text-muted-foreground" style={{ top: (min - range.start) * PX }}>
                <bdi>{at(0, min)}</bdi>
              </div>
            ))}
          </div>
        </div>
        {columns.map((one, index) => (
          <GridColumn
            key={one.key}
            column={one}
            index={index}
            range={range}
            today={one.date === today}
            staffNames={staffNames}
            selected={one.items.some((item) => item.id === (cursor?.id ?? selected)) ? cursor?.id ?? selected : null}
            cursor={!moving && cursor && !cursor.id && cursor.col === index ? cursor.min : null}
            ghost={moving && moving.col === index ? moving : null}
          />
        ))}
      </div>
      <div ref={ghost} aria-hidden="true" className="pointer-events-none fixed z-50 hidden overflow-hidden rounded-md border-2 border-primary bg-primary/20 px-1.5 text-xs font-semibold text-foreground" />
      <p aria-live="polite" className="sr-only">{spoken}</p>
    </div>
  );
}
