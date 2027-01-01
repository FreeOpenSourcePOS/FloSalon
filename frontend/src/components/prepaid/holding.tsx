'use client';

/** How a package, membership or voucher reads in a list, on the client card and in its drawer. */
import type { PrepaidHolding } from '@shared/prepaid-types';
import { useTranslations } from 'use-intl';
import { Badge, type Tone } from '@/components/ui/badge';
import { useFormat } from '@/hooks/useFormat';

export function useLeftText() {
  const t = useTranslations('prepaid');
  const { money, number } = useFormat();
  return (held: PrepaidHolding) => {
    if (held.kind === 'voucher') return money(held.balance.amount);
    const total = held.groups.reduce((sum, group) => sum + group.sessions_sold, 0);
    return [
      total > 0 && t('sessionsLeft', { left: number(held.balance.sessions), total: number(total) }),
      held.services_percent > 0 && t('offServices', { percent: number(held.services_percent) }),
      held.products_percent > 0 && t('offProducts', { percent: number(held.products_percent) }),
    ].filter(Boolean).join(' · ');
  };
}

/** Nothing left to use: no sessions, value or percent off. */
export const isUsedUp = (held: PrepaidHolding) => (held.kind === 'voucher'
  ? held.balance.amount <= 0
  : held.balance.sessions <= 0 && !held.services_percent && !held.products_percent);

export function StatusBadge({ held }: { held: PrepaidHolding }) {
  const t = useTranslations('prepaid');
  const tc = useTranslations('common');
  const [tone, text]: [Tone, string] = held.status === 'pending' ? ['warning', t('pending')]
    : held.status === 'cancelled' ? ['neutral', t('cancelled')]
      : held.status === 'replaced' ? ['neutral', t('replaced')]
        : held.expired ? ['warning', t('expired')]
          : isUsedUp(held) ? ['neutral', t('usedUp')] : ['success', tc('active')];
  return <Badge tone={tone}>{text}</Badge>;
}

export function useHolderName() {
  const t = useTranslations('prepaid');
  return (held: PrepaidHolding) => held.customer_name || held.receiver_name || held.buyer_name || t('noClient');
}
