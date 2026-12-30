'use client';

import type { MouseEvent } from 'react';
import { useTranslations } from 'use-intl';
import { FREES_THE_SLOT } from '@shared/appointments';
import { formatStoreLocalDateTime } from '@shared/business-date';
import { useFormat } from '@/hooks/useFormat';
import type { Appointment } from '@/lib/types';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { Avatar } from '@/components/ui/avatar';
import { TONES } from '@/components/ui/badge';
import { STATUS_TONES } from './status';

const HOUR_MS = 3_600_000;
const HOUR_PX = 84;
const MIN_BLOCK_PX = 24;
const SNAP_MS = 15 * 60_000;
/** Hours shown on an empty day. Earlier or later appointments extend them. */
const OPENS = 8;
const CLOSES = 20;

interface Placed { item: Appointment; lane: number; lanes: number }

/** Puts appointments that share time side by side; only cancelled and missed ones can. */
function placeInLanes(items: Appointment[]): Placed[] {
  const placed: Placed[] = [];
  let group: Placed[] = [];
  let laneEnds: number[] = [];
  for (const item of items) {
    const start = Date.parse(item.starts_at);
    if (laneEnds.every((end) => end <= start)) {
      group = [];
      laneEnds = [];
    }
    const free = laneEnds.findIndex((end) => end <= start);
    const lane = free === -1 ? laneEnds.length : free;
    laneEnds[lane] = Date.parse(item.ends_at);
    group.push({ item, lane, lanes: 1 });
    for (const entry of group) entry.lanes = laneEnds.length;
    placed.push(group[group.length - 1]);
  }
  return placed;
}

/** One column per person. Rows are real hours, so a day when clocks change has 23 or 25 of them. */
export function DayGrid({ appointments, staff, dayStart, dayEnd, onOpen, onPick }: {
  appointments: Appointment[];
  staff: { id: string; name: string }[];
  dayStart: string;
  dayEnd: string;
  onOpen: (appointment: Appointment) => void;
  /** Gets the wall time of a clicked free slot, `YYYY-MM-DDTHH:MM`. */
  onPick?: (staffId: string, localStart: string) => void;
}) {
  const t = useTranslations('appointments');
  const { time } = useFormat();
  const timezone = useAuthStore((state) => state.tenant?.timezone) || 'UTC';
  const local = (ms: number) => formatStoreLocalDateTime(new Date(ms), timezone);

  const from = Date.parse(dayStart);
  const dayOver = Date.parse(dayEnd);
  // An appointment may run past the end of the business day.
  const until = Math.max(dayOver, ...appointments.map((a) => Date.parse(a.ends_at)));
  const hours = Array.from({ length: Math.ceil((until - from) / HOUR_MS) }, (_, index) => from + index * HOUR_MS);
  const open = hours.filter((ms) => { if (ms >= dayOver) return false; const hour = Number(local(ms).slice(11, 13)); return hour >= OPENS && hour < CLOSES; });
  const first = Math.min(open[0], ...appointments.map((a) => Date.parse(a.starts_at)));
  const last = Math.max(open[open.length - 1] + HOUR_MS, ...appointments.map((a) => Date.parse(a.ends_at)));
  const rows = hours.filter((ms) => ms + HOUR_MS > first && ms < last);
  const top = rows[0];
  const px = (ms: number) => (ms / HOUR_MS) * HOUR_PX;
  const height = rows.length * HOUR_PX;

  function pick(event: MouseEvent<HTMLDivElement>, staffId: string) {
    const offset = ((event.clientY - event.currentTarget.getBoundingClientRect().top) / HOUR_PX) * HOUR_MS;
    onPick?.(staffId, local(top + Math.floor(offset / SNAP_MS) * SNAP_MS).slice(0, 16).replace(' ', 'T'));
  }

  return (
    <div className="min-h-0 overflow-auto rounded-2xl border border-border bg-card shadow-sm">
      <div className="flex min-w-max">
        <div className="sticky start-0 z-20 w-20 shrink-0 border-e border-border bg-card">
          <div className="sticky top-0 z-10 h-12 border-b border-border bg-secondary" />
          {rows.map((ms) => (
            <div key={ms} style={{ height: HOUR_PX }} className="border-b border-border px-2 pt-1 text-xs text-muted-foreground"><bdi>{time(ms)}</bdi></div>
          ))}
        </div>
        {staff.map((person) => (
          <div key={person.id} className="min-w-40 flex-1 border-e border-border last:border-e-0">
            <div className="sticky top-0 z-10 flex h-12 items-center gap-2.5 border-b border-border bg-secondary px-3 text-sm font-semibold">
              <Avatar name={person.name} />
              <span className="truncate">{person.name}</span>
            </div>
            <div
              className={cn('relative overflow-hidden', onPick && 'cursor-pointer')}
              style={{ height }}
              onClick={onPick ? (event) => pick(event, person.id) : undefined}
            >
              {rows.map((ms) => <div key={ms} style={{ height: HOUR_PX }} className="border-b border-border" />)}
              {placeInLanes(appointments.filter((a) => a.staff_id === person.id)).map(({ item, lane, lanes }) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={(event) => { event.stopPropagation(); onOpen(item); }}
                  aria-label={`${time(item.starts_at)} ${item.customer_name}, ${t(`status.${item.status}`)}`}
                  className={cn(
                    'absolute flex flex-col flex-wrap content-start gap-x-3 overflow-hidden rounded-lg border border-card border-s-[3px] border-s-current px-2 py-0.5 text-start text-xs leading-4 outline-none transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                    TONES[STATUS_TONES[item.status]],
                    FREES_THE_SLOT.includes(item.status) && 'line-through',
                  )}
                  style={{
                    top: px(Date.parse(item.starts_at) - top),
                    height: Math.max(MIN_BLOCK_PX, px(Date.parse(item.ends_at) - Date.parse(item.starts_at))),
                    insetInlineStart: `${(lane / lanes) * 100}%`,
                    width: `${100 / lanes}%`,
                  }}
                >
                  {/* A line that does not fit wraps out of sight instead of being cut in half. */}
                  <span className="w-full shrink-0 truncate font-semibold">{item.customer_name}</span>
                  <span className="w-full shrink-0 truncate"><bdi>{time(item.starts_at)} – {time(item.ends_at)}</bdi></span>
                  <span className="w-full shrink-0 truncate">{item.services.map((service) => service.name).join(', ')}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
