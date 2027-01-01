'use client';

/** Who to remind about a visit, and who to follow up (docs/design/daily-running.md 1). */
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { AppointmentReminders } from '@/components/reminders/AppointmentReminders';
import { FollowUps } from '@/components/reminders/FollowUps';
import { PageHeader } from '@/components/ui/page-header';
import { Segmented } from '@/components/ui/segmented';
import { useCan } from '@/store/auth';

type Tab = 'appointments' | 'follow-ups';

export default function RemindersPage() {
  return <Suspense><Reminders /></Suspense>;
}

function Reminders() {
  const t = useTranslations('daily');
  const tn = useTranslations('nav');
  const canManage = useCan('appointments.manage');
  const linked: Tab = useSearchParams().get('tab') === 'follow-ups' ? 'follow-ups' : 'appointments';
  const [tab, setTab] = useState<Tab>(linked);
  useEffect(() => setTab(linked), [linked]);
  if (!canManage) return null;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader title={t('title')}>
        <Segmented<Tab>
          label={t('title')}
          value={tab}
          onChange={(value) => { setTab(value); window.history.replaceState(null, '', `?tab=${value}`); }}
          options={[{ value: 'appointments', label: tn('appointments') }, { value: 'follow-ups', label: t('followUps') }]}
        />
      </PageHeader>
      {tab === 'appointments' ? <AppointmentReminders /> : <FollowUps />}
    </div>
  );
}
