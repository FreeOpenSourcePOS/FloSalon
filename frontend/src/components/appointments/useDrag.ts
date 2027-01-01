/**
 * Dragging a block with a mouse or pen: to move it (or its visit, by the handle) or to change its length.
 * The ghost is moved by writing its style, so nothing on the calendar is drawn again until the drop.
 * Touch scrolls instead.
 */
import { useEffect, useRef, type PointerEvent, type RefObject } from 'react';
import { dragLength, dragStart } from '@shared/calendar';
import { PX } from './GridColumn';
import type { Grid, Item } from './model';

const THRESHOLD_PX = 5;
const EDGE_PX = 48;
const SCROLL_PX = 14;

export interface Drop {
  item: Item;
  from: number;
  to: number;
  start: number;
  length: number;
  wholeVisit: boolean;
}

export function useDrag({ grid, scroller, ghost, label, onDrop }: {
  grid: Grid;
  scroller: RefObject<HTMLDivElement | null>;
  ghost: RefObject<HTMLDivElement | null>;
  /** What the ghost says at a place. */
  label: (column: number, start: number, length: number) => string;
  onDrop: (drop: Drop) => void;
}) {
  const stop = useRef<() => void>(undefined);
  /** True right after a drag, whose release is also a click. */
  const dragged = useRef(false);
  useEffect(() => () => stop.current?.(), []);

  function begin(event: PointerEvent) {
    dragged.current = false;
    if (event.button !== 0 || event.pointerType === 'touch') return;
    const target = event.target as HTMLElement;
    const id = target.closest<HTMLElement>('[data-line]')?.dataset.line;
    const from = Number(target.closest<HTMLElement>('[data-column]')?.dataset.column);
    const item = grid.columns[from]?.items.find((one) => one.id === id);
    if (!item?.movable) return;
    const grab = target.closest<HTMLElement>('[data-grab]')?.dataset.grab;
    const mode = grab === 'visit' || grab === 'length' ? grab : 'move';
    const bodies = () => [...scroller.current!.querySelectorAll<HTMLElement>('[data-column]')];
    const minuteAt = (body: HTMLElement, y: number) => (y - body.getBoundingClientRect().top) / PX + grid.range.start;
    const grabbed = minuteAt(bodies()[from], event.clientY) - item.start;
    const origin = { x: event.clientX, y: event.clientY };
    let place: Drop | null = null;

    const move = (next: globalThis.PointerEvent) => {
      if (!place && Math.hypot(next.clientX - origin.x, next.clientY - origin.y) < THRESHOLD_PX) return;
      next.preventDefault();
      const view = scroller.current!.getBoundingClientRect();
      if (next.clientY > view.bottom - EDGE_PX) scroller.current!.scrollTop += SCROLL_PX;
      else if (next.clientY < view.top + EDGE_PX * 2) scroller.current!.scrollTop -= SCROLL_PX;
      const all = bodies();
      const over = all.findIndex((body) => {
        const box = body.getBoundingClientRect();
        return next.clientX >= box.left && next.clientX < box.right;
      });
      const to = mode === 'length' ? from : over < 0 ? (place?.to ?? from) : over;
      const pointer = minuteAt(all[to], next.clientY);
      const start = mode === 'length' ? item.start : dragStart(pointer, grabbed, grid.range);
      const length = mode === 'length' ? dragLength(pointer, item.start) : item.end - item.start;
      place = { item, from, to, start, length, wholeVisit: mode === 'visit' };
      const box = all[to].getBoundingClientRect();
      const el = ghost.current!;
      el.style.display = 'block';
      el.style.left = `${box.left}px`;
      el.style.width = `${box.width}px`;
      el.style.top = `${box.top + (start - grid.range.start) * PX}px`;
      el.style.height = `${length * PX}px`;
      el.textContent = label(to, start, length);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('keydown', escape, true);
      if (ghost.current) ghost.current.style.display = 'none';
      dragged.current = !!place;
      stop.current = undefined;
    };
    const up = () => {
      const drop = place;
      end();
      if (drop) onDrop(drop);
    };
    const escape = (key: KeyboardEvent) => {
      if (key.key !== 'Escape') return;
      key.preventDefault();
      key.stopPropagation();
      end();
    };
    stop.current?.();
    stop.current = end;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', end);
    window.addEventListener('keydown', escape, true);
  }

  return { begin, dragged };
}
