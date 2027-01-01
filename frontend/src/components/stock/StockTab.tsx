'use client';

import type { StockList } from '@shared/stock-types';
import { Download, EllipsisVertical, History, PackageOpen, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { LoadFailed } from '@/components/reminders/LoadFailed';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DataTable } from '@/components/ui/data-table';
import { Check } from '@/components/ui/field';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { SearchInput } from '@/components/ui/search-input';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import { useCan } from '@/store/auth';
import { ChangeStockDialog } from './ChangeStockDialog';
import { focusLater, useStockFile } from './shared';

/** `linked` opens the change dialog of that product, from the product form. */
export function StockTab({ linked, onLinkDone, onHistory }: {
  linked: string | null; onLinkDone: () => void; onHistory: (productId: string) => void;
}) {
  const t = useTranslations('stock');
  const tc = useTranslations('common');
  const ta = useTranslations('audit');
  const tb = useTranslations('board');
  const tp = useTranslations('products');
  const tch = useTranslations('calendar.history');
  const { money, number } = useFormat();
  const file = useStockFile();
  const mayChange = useCan('stock.manage');
  const { data, failed, reload } = useLiveGet<StockList>('/stock', ['stock']);
  const [search, setSearch] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);

  const match = search.trim().toLocaleLowerCase();
  const rows = data?.products.filter((product) =>
    (!lowOnly || product.low) && `${product.name} ${product.sku ?? ''}`.toLocaleLowerCase().includes(match));
  const changing = mayChange ? data?.products.find((product) => product.id === (chosen ?? linked)) : undefined;

  const close = () => {
    const id = changing?.id;
    setChosen(null);
    if (linked) onLinkDone();
    if (id) focusLater(`stock_menu_${id}`);
  };

  const download = () => file.save('stock', [
    [t('product'), 'SKU', tb('quantity'), tp('lowStock'), file.heading(t('cost')), file.heading(t('value'))],
    ...rows!.map((p) => [p.name, p.sku, p.quantity, p.low_stock_threshold, file.amount(p.cost), file.amount(p.value)]),
  ]);

  return (
    <div className="space-y-4">
      {failed && <LoadFailed onRetry={() => void reload()} />}
      {data && (
        <dl className="flex flex-wrap gap-3">
          <Card className="min-w-40 px-4 py-3">
            <dt className="text-xs text-muted-foreground">{t('productsLow')}</dt>
            <dd className="text-2xl font-bold tabular-nums">{number(data.low)}</dd>
          </Card>
          <Card className="min-w-40 px-4 py-3">
            <dt className="text-xs text-muted-foreground">{t('valueAtCost')}</dt>
            <dd className="text-2xl font-bold tabular-nums">{money(data.value)}</dd>
            <dd className="text-xs text-muted-foreground">{t('valueHint')}</dd>
          </Card>
        </dl>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SearchInput label={t('search')} value={search} onChange={setSearch} className="w-full max-w-sm" />
        <Check id="stock_low_only" label={t('lowOnly')} checked={lowOnly} onChange={setLowOnly} />
        <Button variant="outline" className="ms-auto" disabled={!rows?.length} onClick={download}>
          <Download className="size-4" /> {ta('download')}
        </Button>
      </div>

      {!(failed && !data) && (
        <DataTable
          loading={!rows}
          empty={rows?.length === 0}
          icon={PackageOpen}
          emptyText={data?.products.length ? tc('noResults') : t('empty')}
          columns={[
            { label: t('product') }, { label: tb('quantity'), end: true }, { label: tp('lowStock'), end: true },
            { label: t('cost'), end: true }, { label: t('value'), end: true }, { label: '' },
          ]}
        >
          {rows?.map((product) => (
            <tr key={product.id}>
              <td className="min-w-40">
                <span className="font-medium">{product.name}</span>
                {product.sku && <bdi dir="ltr" className="block text-xs text-muted-foreground">{product.sku}</bdi>}
              </td>
              <td className="whitespace-nowrap text-end tabular-nums">
                {product.low && <Badge tone="warning" className="me-2">{t('low')}</Badge>}
                <span className="font-semibold">{number(product.quantity)}</span>
              </td>
              <td className="text-end tabular-nums">{number(product.low_stock_threshold)}</td>
              <td className="whitespace-nowrap text-end tabular-nums">{money(product.cost)}</td>
              <td className="whitespace-nowrap text-end tabular-nums">{money(product.value)}</td>
              <td className="text-end">
                <Menu>
                  <MenuTrigger asChild>
                    <Button id={`stock_menu_${product.id}`} variant="ghost" size="icon-sm" aria-label={tb('actionsFor', { name: product.name })}>
                      <EllipsisVertical aria-hidden="true" className="size-4" />
                    </Button>
                  </MenuTrigger>
                  <MenuContent align="end">
                    {mayChange && <MenuItem onSelect={() => setChosen(product.id)}><SlidersHorizontal /> {t('change')}</MenuItem>}
                    <MenuItem onSelect={() => onHistory(product.id)}><History /> {tch('title')}</MenuItem>
                  </MenuContent>
                </Menu>
              </td>
            </tr>
          ))}
        </DataTable>
      )}
      {changing && <ChangeStockDialog key={changing.id} product={changing} onClose={close} onChanged={reload} />}
    </div>
  );
}
