'use client';

import type { StockItem } from '@shared/stock-types';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { SearchInput } from '@/components/ui/search-input';

/** Type part of a name and choose; Enter takes the first. */
export function ProductPicker({ products, onPick }: { products: StockItem[]; onPick: (product: StockItem) => void }) {
  const t = useTranslations('stock');
  const tc = useTranslations('common');
  const [search, setSearch] = useState('');
  const match = search.trim().toLocaleLowerCase();
  const found = match ? products.filter((p) => `${p.name} ${p.sku ?? ''}`.toLocaleLowerCase().includes(match)).slice(0, 8) : [];

  const pick = (product: StockItem) => {
    setSearch('');
    onPick(product);
  };

  return (
    <div
      onKeyDown={(event) => {
        // Enter here must not save the purchase.
        if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        if (found.length) pick(found[0]);
      }}
    >
      <SearchInput label={t('findProduct')} value={search} onChange={setSearch} />
      {!!match && (
        <ul className="mt-2 flex flex-wrap gap-2">
          {found.map((product) => (
            <li key={product.id}>
              <Button type="button" variant="outline" size="sm" onClick={() => pick(product)}>
                <Plus aria-hidden="true" className="size-4" /> {product.name}
              </Button>
            </li>
          ))}
          {!found.length && <li className="text-sm text-muted-foreground" role="status">{tc('noResults')}</li>}
        </ul>
      )}
    </div>
  );
}
