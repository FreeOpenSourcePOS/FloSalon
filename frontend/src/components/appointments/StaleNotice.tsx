'use client';

/** Someone else saved first: what they changed, with what was typed still in the form. */
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';
import type { Visit } from '@/lib/types';
import { stageKey, useWallTime } from './status';

export function StaleNotice({ before, theirs, onKeep, onUse }: {
  before: Visit;
  theirs: Visit;
  onKeep: () => void;
  onUse: () => void;
}) {
  const t = useTranslations('calendar');
  const tc = useTranslations('common');
  const ts = useTranslations('staff');
  const tn = useTranslations('nav');
  const time = useWallTime();
  const services = (visit: Visit) => visit.lines
    .map((line) => [line.name, line.staff_name ?? ts('needsPerson'), line.local_start && time(line.local_start)].filter(Boolean).join(', '))
    .join('; ');
  const shown: [string, (visit: Visit) => string][] = [
    [t('client'), (visit) => [visit.customer_name, visit.customer_phone].filter(Boolean).join(', ')],
    [t('date'), (visit) => visit.business_date],
    [tn('services'), services],
    [t('notes'), (visit) => visit.notes ?? ''],
    [tc('status'), (visit) => t(stageKey(visit.visit_status, visit.stage))],
  ];
  const changed = shown.filter(([, value]) => value(before) !== value(theirs));
  return (
    <Notice role="status">
      <span className="min-w-0 flex-1 font-medium">{t('stale')}</span>
      <ul className="w-full">
        {changed.map(([label, value]) => <li key={label}>{label}: {value(theirs) || '—'}</li>)}
      </ul>
      <Button type="button" size="sm" variant="outline" onClick={onKeep}>{t('keepMine')}</Button>
      <Button type="button" size="sm" variant="ghost" onClick={onUse}>{t('useTheirs')}</Button>
    </Notice>
  );
}
