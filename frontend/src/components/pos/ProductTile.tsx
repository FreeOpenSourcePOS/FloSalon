'use client';

import { Clock, Package } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import type { Category, Product } from '@/lib/types';
import { cn } from '@/lib/utils';

/** The category's colour, mixed into the card so that it suits light and dark. */
export const categoryTint = (color: string | undefined, percent: number) =>
  `color-mix(in oklab, ${color && /^#[0-9a-f]{6}$/i.test(color) ? color : 'var(--accent-solid)'} ${percent}%, var(--card))`;

export function ProductTile({ product, category, inCart, onAdd }: {
  product: Product; category?: Category; inCart: number; onAdd: () => void;
}) {
  const tc = useTranslations('common');
  const tp = useTranslations('products');
  const { money, number } = useFormat();
  const service = product.kind === 'service';
  const Icon = service ? Clock : Package;
  return (
    <button
      type="button"
      onClick={onAdd}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-2xl border bg-card text-start shadow-xs outline-none transition-all hover:-translate-y-0.5 hover:shadow-md focus-visible:ring-[3px] focus-visible:ring-ring/50 active:translate-y-0 active:scale-[0.98]',
        inCart > 0 ? 'border-primary ring-1 ring-primary' : 'border-border',
      )}
    >
      <span aria-hidden="true" className="flex h-16 w-full items-center justify-center text-2xl" style={{ backgroundColor: categoryTint(category?.color, 18) }}>
        <span className="transition-transform group-hover:scale-110">{category?.icon || [...product.name][0]?.toUpperCase()}</span>
      </span>
      {inCart > 0 && (
        <span className="absolute end-2 top-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold tabular-nums text-primary-foreground shadow-sm animate-in zoom-in-50">
          {number(inCart)}
        </span>
      )}
      <span className="flex w-full flex-1 flex-col p-3">
        <span className="line-clamp-2 text-sm font-medium leading-snug">{product.name}</span>
        <span className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
          <Icon aria-hidden="true" className="size-3 shrink-0" />
          <span className="truncate">
            {service
              ? tc('minutes', { count: number(product.service_duration_minutes) })
              : product.track_inventory ? tp('inStock', { count: number(product.stock_quantity) }) : tc('retail')}
          </span>
        </span>
        <span className="mt-auto pt-2 text-base font-semibold tabular-nums text-accent-foreground">{money(product.price)}</span>
      </span>
    </button>
  );
}
