'use client';

import { ChevronDown, Minus, Plus, Trash2, UserRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import type { CartLine, StaffMember } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Avatar } from '@/components/ui/avatar';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '@/components/ui/menu';

const STEP = 'flex size-8 items-center justify-center rounded-lg outline-none transition-colors hover:bg-card focus-visible:ring-2 focus-visible:ring-ring';

export function TicketLine({ line, price, stylists, onQuantity, onStylist, onRemove, children }: {
  line: CartLine;
  /** For one, with the chosen person. */
  price: number;
  stylists: StaffMember[];
  onQuantity: (delta: number) => void;
  onStylist: (id: string) => void;
  onRemove: () => void;
  /** What a package or membership does for the line. */
  children?: ReactNode;
}) {
  const t = useTranslations('pos');
  const tc = useTranslations('common');
  const { money, number } = useFormat();
  const { product, quantity } = line;
  const stylist = stylists.find((person) => person.id === line.stylist_id);
  return (
    <li className="rounded-xl border border-border p-2.5 text-sm animate-in fade-in-0 slide-in-from-bottom-1">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 font-medium leading-snug">{product.name}</div>
          {quantity > 1 && <div className="text-xs tabular-nums text-muted-foreground">{money(price)} × {number(quantity)}</div>}
        </div>
        <span className="font-semibold tabular-nums">{money(price * quantity)}</span>
      </div>
      <div className="mt-2 flex items-center gap-1.5">
        {product.kind === 'service' ? (
          <Menu>
            <MenuTrigger
              aria-label={stylist ? `${t('assignStylist')}: ${stylist.name}` : t('assignStylist')}
              className={cn(
                'flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg border px-1.5 text-xs outline-none transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring',
                stylist || !stylists.length ? 'border-border' : 'border-destructive text-destructive',
              )}
            >
              {stylist ? <Avatar name={stylist.name} className="size-5 text-[0.5625rem]" /> : <UserRound className="size-4 shrink-0" />}
              <span className="flex-1 truncate text-start">{stylist?.name ?? t('assignStylist')}</span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            </MenuTrigger>
            <MenuContent align="start">
              <MenuRadioGroup value={line.stylist_id ?? ''} onValueChange={onStylist}>
                <MenuRadioItem value=""><UserRound className="mx-1" /> {tc('none')}</MenuRadioItem>
                {stylists.map((person) => (
                  <MenuRadioItem key={person.id} value={person.id}><Avatar name={person.name} className="size-6" /> {person.name}</MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
        ) : <span className="flex-1" />}
        <div className="flex items-center rounded-xl bg-secondary p-0.5">
          <button type="button" onClick={() => onQuantity(-1)} aria-label={t('decrease')} className={STEP}><Minus className="size-3.5" /></button>
          <span className="min-w-6 text-center font-semibold tabular-nums">{number(quantity)}</span>
          <button type="button" onClick={() => onQuantity(1)} aria-label={t('increase')} className={STEP}><Plus className="size-3.5" /></button>
        </div>
        <button type="button" onClick={onRemove} aria-label={tc('remove')} className="flex size-8 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-secondary hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring">
          <Trash2 className="size-4" />
        </button>
      </div>
      <div className="mt-2 space-y-1 empty:hidden">{children}</div>
    </li>
  );
}
