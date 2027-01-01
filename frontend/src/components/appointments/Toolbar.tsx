'use client';

import { ChevronLeft, ChevronRight, Hourglass, Keyboard, Plus, Printer, UserPlus } from 'lucide-react';
import type { Ref } from 'react';
import { useTranslations } from 'use-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';
import { IconButton } from '@/components/ui/icon-button';
import { LiveNote } from '@/components/ui/live-note';
import { PageHeader } from '@/components/ui/page-header';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { useFormat } from '@/hooks/useFormat';
import type { Visit } from '@/lib/types';
import type { ColourBy, Schedule } from './model';
import { SearchBox } from './SearchBox';

export type View = 'day' | 'week' | 'rooms' | 'list';

export function Toolbar(props: {
  note: string;
  live: boolean;
  canManage: boolean;
  view: View;
  onView: (view: View) => void;
  date: string;
  isToday: boolean;
  onDate: (date: string) => void;
  onToday: () => void;
  onStep: (direction: -1 | 1) => void;
  colourBy: ColourBy;
  onColourBy: (colourBy: ColourBy) => void;
  /** Whose week is shown, or `all`. */
  weekOf: string;
  onWeekOf: (staffId: string) => void;
  schedule: Schedule | null;
  searchRef: Ref<HTMLInputElement>;
  onFound: (visit: Visit) => void;
  onPrint: () => void;
  onKeys: () => void;
  /** How many are waiting, when known. */
  waiting: number | null;
  onWaitlist: () => void;
  onWalkIn: () => void;
  onNew: () => void;
}) {
  const t = useTranslations('calendar');
  const tn = useTranslations('nav');
  const tc = useTranslations('common');
  const td = useTranslations('dashboard');
  const tdaily = useTranslations('daily');
  const { number } = useFormat();
  const views = (props.canManage ? ['day', 'week', 'rooms', 'list'] : ['day', 'week']) as View[];
  const flip = '[&_svg]:rtl:-scale-x-100';
  return (
    <div className="space-y-3">
      <PageHeader title={t('title')} note={<bdi>{props.note}</bdi>}>
        <LiveNote live={props.live} />
        {props.canManage && (
          <>
            <SearchBox inputRef={props.searchRef} onPick={props.onFound} />
            <Button variant="outline" onClick={props.onWaitlist}>
              <Hourglass className="size-4" /> {tdaily('waitlist')}
              {!!props.waiting && <Badge tone="accent">{number(props.waiting)}</Badge>}
            </Button>
            <Button variant="outline" onClick={props.onWalkIn}><UserPlus className="size-4" /> {t('walkIn')}</Button>
            <Button onClick={props.onNew}><Plus className="size-4" /> {t('new')}</Button>
          </>
        )}
      </PageHeader>
      <div className="flex flex-wrap items-center gap-2">
        <IconButton icon={ChevronLeft} label={t('previous')} variant="outline" size="icon" className={flip} onClick={() => props.onStep(-1)} />
        <Button variant="outline" disabled={props.isToday} onClick={props.onToday}>{t('today')}</Button>
        <IconButton icon={ChevronRight} label={t('next')} variant="outline" size="icon" className={flip} onClick={() => props.onStep(1)} />
        {props.date && (
          <DateInput
            key={props.date}
            aria-label={t('date')}
            pickerLabel={td('openDatePicker')}
            defaultValue={props.date}
            onChange={(e) => { if (e.target.value >= '2000-01-01') props.onDate(e.target.value); }}
          />
        )}
        <Segmented<View> label={t('view')} value={props.view} onChange={props.onView} options={views.map((value) => ({ value, label: t(`views.${value}`) }))} className="me-auto" />
        {props.view === 'week' && props.canManage && (
          <Select aria-label={t('person')} value={props.weekOf} onChange={(e) => props.onWeekOf(e.target.value)} className="w-44">
            <option value="all">{t('allStaff')}</option>
            {props.schedule?.staff.filter((person) => person.does_services && !person.left_on)
              .map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </Select>
        )}
        {props.view !== 'list' && (
          <Select aria-label={t('colourBy')} title={t('colourBy')} value={props.colourBy} onChange={(e) => props.onColourBy(e.target.value as ColourBy)} className="w-40">
            <option value="status">{tc('status')}</option>
            <option value="staff">{tn('staff')}</option>
            <option value="category">{t('serviceType')}</option>
          </Select>
        )}
        {props.canManage && <IconButton icon={Printer} label={t('print')} variant="outline" size="icon" onClick={props.onPrint} />}
        <IconButton icon={Keyboard} label={t('keys.title')} variant="outline" size="icon" onClick={props.onKeys} />
      </div>
    </div>
  );
}
