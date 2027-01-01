'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { useAuthStore, useCan } from '@/store/auth';
import { PayDetails } from '@/components/pay/PayDetails';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { Segmented } from '@/components/ui/segmented';
import { Team } from './Team';

/** Today in the store's time zone, as the date inputs want it. */
const today = (timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export default function PayPage() {
  const t = useTranslations('pay');
  const tn = useTranslations('nav');
  const { date } = useFormat();
  const timezone = useAuthStore((state) => state.tenant?.timezone) || 'UTC';
  const canSeeAll = useCan('pay.view-all');
  const canSeeOwn = useCan('pay.own');
  const [tab, setTab] = useState<'team' | 'mine'>('team');
  const [to, setTo] = useState(() => today(timezone));
  const [from, setFrom] = useState(() => `${today(timezone).slice(0, 8)}01`);
  const shown = !canSeeAll ? 'mine' : !canSeeOwn ? 'team' : tab;
  const wrong = !!from && !!to && to < from;
  const ready = !!from && !!to && !wrong;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader title={shown === 'mine' ? t('mine') : tn('pay')}>
        {canSeeAll && canSeeOwn && (
          <Segmented label={tn('pay')} value={tab} onChange={setTab} options={[{ value: 'team', label: t('team') }, { value: 'mine', label: t('mine') }]} />
        )}
      </PageHeader>
      <div className="flex flex-wrap gap-3">
        <Field label={t('from')} htmlFor="pay_from" className="w-44">
          <Input id="pay_from" type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label={t('to')} htmlFor="pay_to" className="w-44">
          <Input id="pay_to" type="date" required value={to} onChange={(e) => setTo(e.target.value)}
            problem={wrong ? t('badDates', { date: date(from) }) : undefined} early />
        </Field>
      </div>
      {ready && (shown === 'team' ? <Team from={from} to={to} /> : <PayDetails path="/pay/mine" from={from} to={to} />)}
    </div>
  );
}
