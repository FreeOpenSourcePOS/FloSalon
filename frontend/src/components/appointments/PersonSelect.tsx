'use client';

/** Who does a service: any, then those free at that time, then the others. */
import { useTranslations } from 'use-intl';
import { canDoService } from '@shared/scheduling';
import { Select } from '@/components/ui/select';
import type { Choices, Schedule } from './model';

/** Staff who do this service. */
export function ableStaff(serviceId: string, schedule: Schedule, choices: Choices) {
  const data = { ...schedule, visits: [], blocks: [], services: choices.products };
  return schedule.staff.filter((person) => person.does_services && !person.left_on && canDoService(person, serviceId, data));
}

export function PersonSelect({ id, value, serviceId, schedule, choices, free, label, disabled, onChange }: {
  id: string;
  value: string;
  serviceId: string;
  schedule: Schedule;
  choices: Choices;
  /** Free at the time of this line, when the check has said. */
  free?: { id: string; name: string }[];
  label?: string;
  disabled?: boolean;
  onChange: (staff: string) => void;
}) {
  const t = useTranslations('calendar');
  const ts = useTranslations('staff');
  const freeIds = new Set(free?.map((person) => person.id));
  const others = ableStaff(serviceId, schedule, choices).filter((person) => !freeIds.has(person.id));
  const chosen = value && value !== 'any' && !freeIds.has(value) && !others.some((person) => person.id === value)
    ? schedule.staff.find((person) => person.id === value) : undefined;
  const option = (person: { id: string; name: string }) => <option key={person.id} value={person.id}>{person.name}</option>;
  return (
    <Select id={id} aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {value === '' && <option value="">{ts('needsPerson')}</option>}
      <option value="any">{t('anyPerson')}</option>
      {chosen && option(chosen)}
      {free && free.length > 0 && <optgroup label={t('freeThen')}>{free.map(option)}</optgroup>}
      {others.length > 0 && (free?.length ? <optgroup label={t('others')}>{others.map(option)}</optgroup> : others.map(option))}
    </Select>
  );
}
