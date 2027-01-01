'use client';

/** The two parts of the booking form that are about a series. */
import { useTranslations } from 'use-intl';
import { Segmented } from '@/components/ui/segmented';
import { PatternFields } from './PatternFields';
import { ScopeChoice } from './ScopeChoice';
import { SeriesDates } from './SeriesDates';
import type { BookingRepeat } from './useBookingRepeat';

/** For a new booking. */
export function RepeatPart({ repeat }: { repeat: BookingRepeat }) {
  const t = useTranslations('repeat');
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium">{t('title')}</h3>
      <Segmented
        label={t('title')}
        value={repeat.on ? 'on' : 'off'}
        onChange={(value) => repeat.setOn(value === 'on')}
        options={[{ value: 'off', label: t('off') }, { value: 'on', label: t('on') }]}
        className="flex flex-wrap"
      />
      {repeat.on && <PatternFields pattern={repeat.pattern} last={repeat.last} beyond={repeat.beyond} />}
      {repeat.on && <SeriesDates series={repeat.series} mode="book" />}
    </div>
  );
}

/** For a change of a visit that has later ones. */
export function LaterPart({ repeat }: { repeat: BookingRepeat }) {
  const t = useTranslations('repeat');
  if (!repeat.later) return null;
  return (
    <div className="space-y-2">
      {repeat.otherClient && <p role="status" className="text-sm">{t('clientOnlyThis')}</p>}
      <ScopeChoice
        legend={t('changeWhich')}
        later={repeat.later}
        value={repeat.following}
        onChange={repeat.setForLater}
        laterOff={repeat.otherClient}
      />
      {repeat.following && <SeriesDates series={repeat.series} mode="change" />}
    </div>
  );
}
