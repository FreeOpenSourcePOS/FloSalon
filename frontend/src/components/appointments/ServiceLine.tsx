'use client';

/** One service of the booking: person, start, folded-away timing and room, and what the check says of it. */
import { Trash2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useFormat } from '@/hooks/useFormat';
import type { PlacedClash } from './api';
import { ClashList } from './clash';
import { TIMINGS, type FormLine, type Start, type Timing } from './formState';
import type { Choices, Schedule } from './model';
import { PersonSelect } from './PersonSelect';
import { useWallTime } from './status';
import type { CheckedLine } from './useCheck';

export function ServiceLine({ line, index, schedule, choices, checked, clashes, at, onChange, onRemove }: {
  line: FormLine;
  index: number;
  schedule: Schedule;
  choices: Choices;
  checked?: CheckedLine;
  clashes: PlacedClash[];
  /** The wall time the line is set to, when it starts at its own time. */
  at: string;
  onChange: (line: FormLine) => void;
  onRemove?: () => void;
}) {
  const t = useTranslations('calendar');
  const tc = useTranslations('common');
  const ts = useTranslations('schedule');
  const tp = useTranslations('products');
  const { money } = useFormat();
  const time = useWallTime();
  const product = choices.products.find((one) => one.id === line.service_id);
  const rooms = schedule.resources.filter((resource) => resource.group_name === product?.resource_group && resource.is_active);
  const locked = !!line.saved?.started;
  const id = `line_${line.key}`;
  const labels: Record<Timing, string> = {
    duration: tp('duration'), processing: ts('processing'), finishing: ts('finishing'), cleanup: ts('cleanup'),
  };
  const usual: Record<Timing, number> = line.saved ?? {
    duration: product?.service_duration_minutes ?? 0,
    processing: product?.processing_minutes ?? 0,
    finishing: product?.finishing_minutes ?? 0,
    cleanup: product?.cleanup_minutes ?? 0,
  };
  const price = checked?.price ?? line.saved?.price;

  return (
    <li className="space-y-2 rounded-xl border border-border p-3">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{line.name}</span>
        {onRemove && !locked && <IconButton icon={Trash2} label={tc('remove')} name={line.name} destructive onClick={onRemove} />}
      </div>
      <PersonSelect
        id={`${id}_staff`}
        label={`${ts('staffMember')}: ${line.name}`}
        value={line.staff}
        serviceId={line.service_id}
        schedule={schedule}
        choices={choices}
        free={checked?.free_people}
        disabled={locked}
        onChange={(staff) => onChange({ ...line, staff })}
      />
      {index > 0 && !locked && line.start !== 'keep' && (
        <Select aria-label={`${t('starts')}: ${line.name}`} value={line.start} onChange={(e) => onChange({ ...line, start: e.target.value as Start })}>
          <option value="after">{t('startsAfter')}</option>
          <option value="same">{t('startsSame')}</option>
          {line.saved && line.offset !== 0 && <option value="at">{t('startsAt', { time: time(at) })}</option>}
        </Select>
      )}
      {!locked && (
        <details className="text-sm">
          <summary className="rounded text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">{t('timing')}</summary>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {TIMINGS.map((field) => (
              <Field key={field} label={labels[field]} htmlFor={`${id}_${field}`}>
                <Input
                  id={`${id}_${field}`}
                  type="number"
                  min={field === 'duration' ? 1 : 0}
                  max={1440}
                  placeholder={String(usual[field])}
                  value={line.timing[field]}
                  onChange={(e) => onChange({ ...line, timing: { ...line.timing, [field]: e.target.value } })}
                />
              </Field>
            ))}
            {rooms.length > 0 && (
              <Field label={t('room')} htmlFor={`${id}_room`} className="col-span-2">
                <Select id={`${id}_room`} value={line.resource} onChange={(e) => onChange({ ...line, resource: e.target.value })}>
                  <option value="">{t('automatic')}</option>
                  {rooms.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}
                </Select>
              </Field>
            )}
          </div>
        </details>
      )}
      <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        {price !== undefined && <span className="font-semibold text-foreground tabular-nums">{money(price)}</span>}
        {checked?.local_start && checked.ends_at && (
          <span><bdi>{time(checked.local_start)} – {time(checked.local_end!)}</bdi></span>
        )}
        {checked?.resource_id && <span>{schedule.resources.find((room) => room.id === checked.resource_id)?.name}</span>}
      </p>
      {checked?.nobody_free && <p role="status" className="text-xs font-medium text-destructive">{t('nobodyFree')}</p>}
      <ClashList clashes={clashes} />
    </li>
  );
}
