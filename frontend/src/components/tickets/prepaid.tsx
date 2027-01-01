'use client';

import { Ticket } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { PrepaidHolding, TaxTiming } from '@shared/prepaid-types';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';

const NONE: PrepaidHolding[] = [];

/** What a client holds or shares. Give no client to one who may not use it. Fetched again when `version` changes. */
export function useHoldings(customerId: string | null | undefined, version?: unknown) {
  const [found, setFound] = useState<{ id: string; holdings: PrepaidHolding[] } | null>(null);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    if (!customerId) return;
    try {
      const { data } = await api.get('/prepaid', { params: { customer_id: customerId } });
      setFound({ id: customerId, holdings: data.holdings });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [customerId]);
  useEffect(() => { void reload(); }, [reload, version]);

  return { holdings: customerId && found?.id === customerId ? found.holdings : NONE, failed: !!customerId && failed, reload };
}

/** One group of sessions that a line can use. */
export interface Offer {
  key: string;
  /** Of the package or membership. */
  name: string;
  left: number;
  group: number;
  taxAt: TaxTiming;
  /** A holding there is, or else the key of the sale on this ticket. */
  holdingId?: string;
  saleKey?: string;
}

/** What of `holdings` covers a service for a client. `soldHere` are the item ids of the ticket. */
export function offersFor(holdings: PrepaidHolding[], customerId: string, productId: string, soldHere?: Set<number>): Offer[] {
  return holdings
    .filter((held) => held.kind !== 'voucher'
      && (held.customer_id === customerId || held.people.some((person) => person.customer_id === customerId))
      && ((held.status === 'active' && !held.expired)
        || (held.status === 'pending' && held.tax_at === 'sale' && !!soldHere?.has(held.sale_order_item_id ?? 0))))
    .flatMap((held) => held.groups
      .filter((group) => group.service_ids.includes(productId) && group.sessions_left > 0)
      .map((group) => ({
        key: `${held.id}|${group.index}`, name: held.name, left: group.sessions_left, group: group.index, taxAt: held.tax_at, holdingId: held.id,
      })));
}

/** "Facial: 4 left · Use", one button for each package or membership that covers the line. Never applied by itself. */
export function UseOffers({ service, offers, disabled, onUse }: {
  service: string; offers: Offer[]; disabled?: boolean; onUse: (offer: Offer) => void;
}) {
  const t = useTranslations('sell');
  const { number } = useFormat();
  if (!offers.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {offers.map((offer) => (
        <Button key={offer.key} type="button" variant="outline" size="sm" disabled={disabled} title={offer.name}
          className="h-auto min-h-8 whitespace-normal py-1 text-start" onClick={() => onUse(offer)}>
          <Ticket aria-hidden="true" className="size-3.5 shrink-0" />
          <span>
            {t('use', { service, left: number(offer.left) })}
            {offers.length > 1 && <span className="block text-xs font-normal text-muted-foreground">{offer.name}</span>}
          </span>
        </Button>
      ))}
    </div>
  );
}

/** What is taken off a line, with the button to take a package or voucher off again. */
export function CoverNotes({ cover = 0, fromSession, member = 0, name, disabled, onTakeOff }: {
  cover?: number; fromSession?: boolean; member?: number; name: string; disabled?: boolean; onTakeOff?: () => void;
}) {
  const t = useTranslations('sell');
  const { money } = useFormat();
  if (!cover && !member && !fromSession) return null;
  return (
    <div className="space-y-1 text-xs text-accent-foreground">
      {(cover > 0 || fromSession) && (
        <div className="flex items-center justify-between gap-2">
          <span className="tabular-nums">{t(fromSession ? 'fromPackage' : 'fromVoucher')}{cover > 0 && ` −${money(cover)}`}</span>
          {onTakeOff && (
            <Button type="button" variant="ghost" size="sm" className="h-7" disabled={disabled} aria-label={`${t('takeOff')}: ${name}`} onClick={onTakeOff}>
              {t('takeOff')}
            </Button>
          )}
        </div>
      )}
      {member > 0 && <p className="tabular-nums">{t('memberDiscount')} −{money(member)}</p>}
    </div>
  );
}
