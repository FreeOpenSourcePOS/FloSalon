'use client';

import { CalendarCheck, Gift, Layers, Trash2, UserPlus, X } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'use-intl';
import type { ItemSaleRequest, PlansAnswer, PrepaidKind, PrepaidSettingsAnswer, PrepaidPlan, TaxTiming } from '@shared/prepaid-types';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { CartLine, Customer } from '@/lib/types';
import { ClientPicker } from '@/components/pos/ClientPicker';
import type { Offer } from '@/components/tickets/prepaid';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Skeleton } from '@/components/ui/skeleton';

/** A package, membership or voucher on the ticket being made. */
export interface Sale {
  key: string;
  /** The catalogue row the line is of. */
  productId: string;
  kind: PrepaidKind;
  name: string;
  price: number;
  request: ItemSaleRequest;
  /** Who a package is shared with, or a voucher is for. */
  people: { id: string; name: string }[];
}

interface Shelf {
  plans: PrepaidPlan[];
  voucherProductId: string;
  timing: Record<PrepaidKind, TaxTiming>;
}

/** The plans on sale and when each kind is taxed. Nothing is fetched for one who may not sell. */
export function useShelf(allowed: boolean) {
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    if (!allowed) return;
    try {
      const [plans, settings] = await Promise.all([api.get<PlansAnswer>('/prepaid/plans'), api.get<PrepaidSettingsAnswer>('/prepaid/settings')]);
      const { tax } = settings.data;
      setShelf({
        plans: plans.data.plans.filter((plan) => plan.is_active),
        voucherProductId: plans.data.voucher_product_id,
        timing: { package: tax.package.timing, membership: tax.membership.timing, voucher: tax.voucher.timing },
      });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [allowed]);
  useEffect(() => { void reload(); }, [reload]);

  return { shelf, failed, reload };
}

/** Sessions sold on this ticket that a service on it can use. Only where the sale is taxed now. */
export function offersFromSales(sales: Sale[], shelf: Shelf | null, productId: string): Offer[] {
  return sales.flatMap((sale) => {
    const plan = shelf?.plans.find((entry) => entry.id === sale.request.plan_id);
    if (!plan || shelf!.timing[plan.kind] !== 'sale') return [];
    return plan.groups.flatMap((group, index) => (group.service_ids.includes(productId)
      ? [{ key: `new:${sale.key}|${index}`, name: plan.name, left: group.sessions, group: index, taxAt: 'sale' as const, saleKey: sale.key }]
      : []));
  });
}

/**
 * What each line has chosen to use, and what it could still use. A choice that no longer fits (another client, too
 * few sessions) is left out.
 */
export function shareOffers(lines: CartLine[], offersOf: (productId: string) => Offer[]) {
  const used = new Map<string, Offer>();
  const taken = new Map<string, number>();
  for (const line of lines) {
    const offer = line.use ? offersOf(line.product.id).find((entry) => entry.key === line.use) : undefined;
    if (offer && (taken.get(offer.key) ?? 0) + line.quantity <= offer.left) {
      used.set(line.product.id, offer);
      taken.set(offer.key, (taken.get(offer.key) ?? 0) + line.quantity);
    }
  }
  const open = (line: CartLine) => (used.has(line.product.id) ? [] : offersOf(line.product.id)
    .map((offer) => ({ ...offer, left: offer.left - (taken.get(offer.key) ?? 0) }))
    .filter((offer) => offer.left >= line.quantity));
  return { used, open };
}

export const planSale = (plan: PrepaidPlan, key: string): Sale => ({
  key, productId: plan.product_id, kind: plan.kind, name: plan.name, price: plan.price, request: { plan_id: plan.id }, people: [],
});

const TILE = 'flex min-h-32 flex-col rounded-2xl border border-border bg-card p-3 text-start shadow-xs outline-none transition-all hover:-translate-y-0.5 hover:shadow-md focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.98]';

export function PlanShelf({ shelf, failed, search, onRetry, onPlan, onVoucher }: {
  shelf: Shelf | null; failed: boolean; search: string;
  onRetry: () => void; onPlan: (plan: PrepaidPlan) => void; onVoucher: () => void;
}) {
  const t = useTranslations('sell');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const { money } = useFormat();
  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={onRetry}>{tp('retry')}</Button>
      </p>
    );
  }
  const plans = shelf?.plans.filter((plan) => plan.name.toLowerCase().includes(search.toLowerCase())) ?? [];
  return (
    <div className="-m-1 min-h-0 flex-1 space-y-3 overflow-y-auto p-1 pb-2">
      <div className="grid auto-rows-max grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3">
        <button type="button" className={TILE} disabled={!shelf} onClick={onVoucher}>
          <Gift aria-hidden="true" className="size-5 text-accent-foreground" />
          <span className="mt-2 text-sm font-medium leading-snug">{t('voucher')}</span>
          <span className="mt-auto pt-2 text-xs text-muted-foreground">{t('anyValue')}</span>
        </button>
        {!shelf && Array.from({ length: 4 }, (_, index) => <Skeleton key={index} className="h-32 rounded-2xl" />)}
        {plans.map((plan) => {
          const Icon = plan.kind === 'package' ? Layers : CalendarCheck;
          return (
            <button key={plan.id} type="button" className={TILE} onClick={() => onPlan(plan)}>
              <Icon aria-hidden="true" className="size-5 text-accent-foreground" />
              <span className="mt-2 line-clamp-2 text-sm font-medium leading-snug">{plan.name}</span>
              <span className="text-xs text-muted-foreground">{t(plan.kind)}</span>
              <span className="mt-auto pt-2 text-base font-semibold tabular-nums text-accent-foreground">{money(plan.price)}</span>
            </button>
          );
        })}
      </div>
      {shelf && !shelf.plans.length && <EmptyState icon={Layers} text={t('noPlans')} />}
    </div>
  );
}

type NewVoucher = Omit<Sale, 'key' | 'productId'>;

export function VoucherDialog({ open, onClose, onAdd }: { open: boolean; onClose: () => void; onAdd: (sale: NewVoucher) => void }) {
  const t = useTranslations('sell');
  return (
    <Modal open={open} onClose={onClose} title={t('voucher')} className="max-w-md">
      <VoucherForm onAdd={onAdd} />
    </Modal>
  );
}

export function VoucherForm({ onAdd }: { onAdd: (sale: NewVoucher) => void }) {
  const t = useTranslations('sell');
  const { moneyStep, roundMoney } = useFormat();
  const [value, setValue] = useState('');
  const [name, setName] = useState('');
  const [client, setClient] = useState<Customer | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    const amount = roundMoney(Number(value));
    if (!(amount > 0)) return;
    const receiver = { ...(client ? { customer_id: client.id } : {}), ...(name.trim() ? { name: name.trim() } : {}) };
    onAdd({
      kind: 'voucher', name: t('voucher'), price: amount, request: { value: amount, receiver },
      people: client || name.trim() ? [{ id: client?.id ?? '', name: name.trim() || client!.name }] : [],
    });
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label={t('value')} htmlFor="voucher_value">
        <Input id="voucher_value" type="number" inputMode="decimal" min={moneyStep} step={moneyStep} required autoFocus
          className="text-end tabular-nums" value={value} onChange={(e) => setValue(e.target.value)} />
      </Field>
      <Field label={t('forName')} htmlFor="voucher_name">
        <Input id="voucher_name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <ClientPicker id="voucher_phone" label={t('forPhone')} onPick={setClient} />
      <Button type="submit" className="w-full" size="xl">{t('addToTicket')}</Button>
    </form>
  );
}

export function SaleLine({ sale, discount, onRemove, onPeople }: {
  sale: Sale; discount: number; onRemove: () => void; onPeople: (people: Sale['people']) => void;
}) {
  const t = useTranslations('sell');
  const tc = useTranslations('common');
  const { money } = useFormat();
  const [adding, setAdding] = useState(false);
  const shared = sale.kind === 'package';
  return (
    <li className="space-y-2 rounded-xl border border-border p-2.5 text-sm animate-in fade-in-0 slide-in-from-bottom-1">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 font-medium leading-snug">{sale.name}</div>
          <div className="text-xs text-muted-foreground">
            {sale.kind !== 'voucher' ? t(sale.kind) : sale.people[0] && t('forPerson', { name: sale.people[0].name })}
          </div>
        </div>
        <span className="font-semibold tabular-nums">{money(sale.price - discount)}</span>
        <button type="button" onClick={onRemove} aria-label={`${tc('remove')}: ${sale.name}`} className="-m-1 flex size-8 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-secondary hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring">
          <Trash2 className="size-4" />
        </button>
      </div>
      {shared && (
        <>
          {sale.people.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {sale.people.map((person) => (
                <li key={person.id} className="flex items-center gap-1 rounded-full bg-secondary ps-2.5 text-xs">
                  {person.name}
                  <button type="button" aria-label={`${tc('remove')}: ${person.name}`} className="flex size-6 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onPeople(sale.people.filter((other) => other !== person))}><X className="size-3" /></button>
                </li>
              ))}
            </ul>
          )}
          {adding ? (
            <ClientPicker id={`share_${sale.key}`} label={t('sharePhone')} onPick={(client) => {
              if (!client) return;
              if (!sale.people.some((person) => person.id === client.id)) onPeople([...sale.people, { id: client.id, name: client.name }]);
              setAdding(false);
            }} />
          ) : (
            <Button type="button" variant="ghost" size="sm" className="h-7" onClick={() => setAdding(true)}>
              <UserPlus aria-hidden="true" className="size-3.5" /> {t('share')}
            </Button>
          )}
        </>
      )}
    </li>
  );
}
