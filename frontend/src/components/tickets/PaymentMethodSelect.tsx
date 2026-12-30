'use client';

import { Banknote, CreditCard, Smartphone, Wallet } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { useAuthStore } from '@/store/auth';
import { Segmented } from '@/components/ui/segmented';

export function PaymentMethodSelect({ value, onChange, allowWallet }: {
  value: string; onChange: (value: string) => void; allowWallet: boolean;
}) {
  const t = useTranslations('payment');
  const country = useAuthStore((state) => state.tenant?.country);
  return (
    <Segmented
      label={t('method')}
      value={value}
      onChange={onChange}
      className="flex w-full [&>label]:min-h-12 [&>label]:min-w-0 [&>label]:flex-1 [&>label>span]:max-w-full [&>label>span]:whitespace-normal [&>label>span]:break-words [&>label]:flex-col [&>label]:gap-0.5 [&>label]:px-1 [&>label]:text-xs"
      options={[
        { value: 'cash', label: t('cash'), icon: Banknote },
        { value: 'card', label: t('card'), icon: CreditCard },
        ...(country === 'IN' ? [{ value: 'upi', label: 'UPI', icon: Smartphone }] : []),
        ...(allowWallet ? [{ value: 'wallet', label: t('wallet'), icon: Wallet }] : []),
      ]}
    />
  );
}
