'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useCan } from '@/store/auth';
import { PageHeader } from '@/components/ui/page-header';
import { Segmented } from '@/components/ui/segmented';
import { PastDays } from './PastDays';
import { Today } from './Today';

export default function CashPage() {
  const t = useTranslations('cash');
  const tn = useTranslations('nav');
  const canRun = useCan('cash.day');
  const [tab, setTab] = useState<'today' | 'past'>('today');
  // An accountant only reads past days.
  const shown = canRun ? tab : 'past';

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader title={tn('cash')}>
        {canRun && (
          <Segmented label={tn('cash')} value={tab} onChange={setTab} options={[{ value: 'today', label: t('today') }, { value: 'past', label: t('past') }]} />
        )}
      </PageHeader>
      {shown === 'today' ? <Today /> : <PastDays onReopened={() => setTab('today')} />}
    </div>
  );
}
