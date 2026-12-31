'use client';

import { Gift } from 'lucide-react';
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { SwitchRow } from '@/components/ui/switch';

interface Loyalty {
  loyalty_enabled: boolean;
  loyalty_expiry_days: number | string;
  loyalty_points_per_rs: number | string;
  loyalty_redeem_value: number | string;
}

export default function LoyaltyTab() {
  const t = useTranslations('loyalty');
  const tc = useTranslations('common');
  const ts = useTranslations('settings');
  const apiError = useApiError();
  const { money } = useFormat();
  const [form, setForm] = useState<Loyalty | null>(null);

  useEffect(() => {
    api.get('/settings/loyalty').then((res) => setForm(res.data)).catch((err) => toast.error(apiError(err, tc('loadFailed'))));
  }, [apiError, tc]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      const { data } = await api.put('/settings/loyalty', form);
      setForm(data);
      toast.success(tc('saved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  if (!form) return <Skeleton className="h-72 rounded-2xl" />;
  const numberField = (key: 'loyalty_points_per_rs' | 'loyalty_redeem_value' | 'loyalty_expiry_days', label: string, step: string) => (
    <Field label={label} htmlFor={key}>
      <Input id={key} type="number" min={step === '1' ? 1 : 0} step={step} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} required />
    </Field>
  );

  return (
    <Section icon={Gift} color="violet" title={ts('tabs.loyalty')}>
      <form onSubmit={save} className="space-y-5 p-5">
        <SwitchRow id="loyalty_enabled" label={t('enable')} checked={form.loyalty_enabled} onChange={(loyalty_enabled) => setForm({ ...form, loyalty_enabled })} />
        <div className="grid gap-4 sm:grid-cols-2">
          {numberField('loyalty_points_per_rs', t('pointsPer', { amount: money(1) }), 'any')}
          {numberField('loyalty_redeem_value', t('redeemValue'), 'any')}
          {numberField('loyalty_expiry_days', t('expiryDays'), '1')}
        </div>
        <Button type="submit">{tc('save')}</Button>
      </form>
    </Section>
  );
}
