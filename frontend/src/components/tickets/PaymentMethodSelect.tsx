'use client';

import { useTranslations } from 'use-intl';
import { useAuthStore } from '@/store/auth';
import { Select } from '@/components/ui/select';

export function PaymentMethodSelect({ id, value, onChange, allowWallet }: {
  id: string; value: string; onChange: (value: string) => void; allowWallet: boolean;
}) {
  const t = useTranslations('payment');
  const country = useAuthStore((state) => state.tenant?.country);
  return (
    <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="cash">{t('cash')}</option>
      <option value="card">{t('card')}</option>
      {country === 'IN' && <option value="upi">UPI</option>}
      {allowWallet && <option value="wallet">{t('wallet')}</option>}
    </Select>
  );
}
