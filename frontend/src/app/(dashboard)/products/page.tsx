'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import api from '@/lib/api';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import type { Product, Category, TaxPack } from '@/lib/types';
import { useAuthStore, useCan } from '@/store/auth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { IconButton } from '@/components/ui/icon-button';
import { IconTile } from '@/components/ui/icon-tile';
import { Input } from '@/components/ui/input';
import { Check, Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { ServiceTiming } from '@/components/products/ServiceTiming';
import { Categories } from './Categories';
import { Package, Pencil, Plus, Scissors, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';

const EMPTY_FORM = {
  name: '', category_id: '', price: '', kind: 'service', service_duration_minutes: '30',
  sku: '', stock_quantity: '', low_stock_threshold: '5', track_inventory: false,
  tax_type: 'none', tax_rate: '0', tax_category_id: '', hsn_sac: '',
  processing_minutes: '', finishing_minutes: '', cleanup_minutes: '', resource_group: '',
};

export default function ServicesPage() {
  const t = useTranslations('products');
  const tc = useTranslations('common');
  const ts = useTranslations('stock');
  const apiError = useApiError();
  const { money, number, moneyStep } = useFormat();
  const canSeeTax = useCan('tax.manage');
  const canChangeStock = useCan('stock.manage');
  const india = useAuthStore((state) => state.tenant?.country) === 'IN';
  const [pack, setPack] = useState<TaxPack | null>(null);
  const [products, setProducts] = useState<Product[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);

  /** Once saved as tracked, the quantity changes only on the stock page. */
  const tracked = editing?.kind === 'retail' && editing.track_inventory === 1 ? editing : null;

  const load = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([api.get('/products'), api.get('/categories')]);
      setProducts(p.data.products);
      setCategories(c.data.categories);
    } catch (err) {
      setProducts((current) => current ?? []);
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (canSeeTax) api.get('/tax-packs').then((res) => setPack(res.data.active)).catch(() => {});
  }, [canSeeTax]);

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setOpen(true);
  }

  function openEdit(p: Product) {
    setEditing(p);
    setForm({
      name: p.name, category_id: p.category_id || '', price: String(p.price), kind: p.kind,
      service_duration_minutes: String(p.service_duration_minutes || 30),
      sku: p.sku || '', stock_quantity: String(p.stock_quantity), low_stock_threshold: String(p.low_stock_threshold),
      track_inventory: p.track_inventory === 1, tax_type: p.tax_type, tax_rate: String(p.tax_rate),
      tax_category_id: p.tax_category_id || '', hsn_sac: p.hsn_sac || '',
      processing_minutes: String(p.processing_minutes || ''), finishing_minutes: String(p.finishing_minutes || ''),
      cleanup_minutes: String(p.cleanup_minutes || ''), resource_group: p.resource_group || '',
    });
    setOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const isService = form.kind === 'service';
    const payload = {
      name: form.name,
      category_id: form.category_id || null,
      price: Number(form.price),
      kind: form.kind,
      service_duration_minutes: isService ? Number(form.service_duration_minutes) || 0 : 0,
      sku: !isService ? form.sku || null : null,
      track_inventory: !isService && form.track_inventory,
      ...(tracked ? {} : { stock_quantity: !isService ? Number(form.stock_quantity) || 0 : 0 }),
      low_stock_threshold: !isService && form.low_stock_threshold !== '' ? Number(form.low_stock_threshold) : 5,
      tax_type: form.tax_type,
      tax_rate: Number(form.tax_rate) || 0,
      tax_category_id: form.tax_category_id || null,
      hsn_sac: form.hsn_sac.trim() || null,
      processing_minutes: isService ? Number(form.processing_minutes) || 0 : 0,
      finishing_minutes: isService ? Number(form.finishing_minutes) || 0 : 0,
      cleanup_minutes: isService ? Number(form.cleanup_minutes) || 0 : 0,
      resource_group: isService ? form.resource_group || null : null,
    };
    try {
      if (editing) {
        await api.put(`/products/${editing.id}`, payload);
        toast.success(tc('saved'));
      } else {
        await api.post('/products', payload);
        toast.success(tc('saved'));
      }
      setOpen(false);
      load();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  async function handleDelete(id: string) {
    if (!confirm(t('confirmDelete'))) return;
    try {
      await api.delete(`/products/${id}`);
      load();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHeader title={t('title')}>
        <Categories onChanged={() => void load()} />
        <Button onClick={openCreate}><Plus className="size-4" /> {tc('add')}</Button>
      </PageHeader>

      <DataTable
        loading={!products}
        empty={products?.length === 0}
        icon={Scissors}
        emptyText={t('empty')}
        columns={[{ label: tc('name') }, { label: t('type') }, { label: t('category') }, { label: t('details') }, { label: t('price'), end: true }, { label: '' }]}
      >
        {products?.map((p) => (
          <tr key={p.id}>
            <td>
              <span className="flex min-w-40 items-center gap-3 font-medium">
                <IconTile icon={p.kind === 'service' ? Scissors : Package} color={p.kind === 'service' ? 'accent' : 'blue'} size="sm" />
                {p.name}
              </span>
            </td>
            <td><Badge tone={p.kind === 'service' ? 'accent' : 'neutral'}>{p.kind === 'service' ? tc('service') : tc('retail')}</Badge></td>
            <td>{p.category?.name || '—'}</td>
            <td className="whitespace-nowrap text-muted-foreground">
              {p.kind === 'service' ? tc('minutes', { count: number(p.service_duration_minutes) }) : (p.track_inventory === 1 ? t('inStock', { count: number(p.stock_quantity) }) : '—')}
            </td>
            <td className="whitespace-nowrap text-end font-semibold tabular-nums">{money(p.price)}</td>
            <td className="whitespace-nowrap text-end">
              <IconButton icon={Pencil} label={tc('edit')} name={p.name} onClick={() => openEdit(p)} />
              <IconButton icon={Trash2} label={tc('delete')} name={p.name} destructive onClick={() => handleDelete(p.id)} />
            </td>
          </tr>
        ))}
      </DataTable>

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? t('edit') : t('add')}>
        <form onSubmit={handleSubmit} className="space-y-4">
          <Field label={t('type')} htmlFor="product_kind">
            <Select id="product_kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              <option value="service">{t('kindService')}</option>
              <option value="retail">{t('kindRetail')}</option>
            </Select>
          </Field>
          <Field label={tc('name')} htmlFor="product_name">
            <Input id="product_name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('category')} htmlFor="product_category">
              <Select id="product_category" value={form.category_id} onChange={(e) => setForm({ ...form, category_id: e.target.value })}>
                <option value="">{tc('none')}</option>
                {/* A switched-off category is listed only for what is already in it. */}
                {categories.filter((c) => c.is_active || c.id === form.category_id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label={t('price')} htmlFor="product_price">
              <Input id="product_price" type="number" min={0} step={moneyStep} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} required />
            </Field>
          </div>

          {form.kind === 'service' ? (
            <>
              <Field label={t('duration')} htmlFor="product_duration">
                <Input id="product_duration" type="number" value={form.service_duration_minutes} onChange={(e) => setForm({ ...form, service_duration_minutes: e.target.value })} required />
              </Field>
              <ServiceTiming duration={form.service_duration_minutes} value={form} onChange={(changes) => setForm({ ...form, ...changes })} />
            </>
          ) : (
            <>
              <Field label="SKU" htmlFor="product_sku">
                <Input id="product_sku" value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
              </Field>
              <Check id="track_inventory" label={t('trackStock')} checked={form.track_inventory} onChange={(track_inventory) => setForm({ ...form, track_inventory })} />
              {form.track_inventory && (
                <div className="grid grid-cols-2 gap-3">
                  {tracked ? (
                    <Field
                      label={t('stockQuantity')} htmlFor="product_stock"
                      hint={canChangeStock && <Link className="underline" href={`/stock?product=${encodeURIComponent(tracked.id)}`}>{ts('change')}</Link>}
                    >
                      <Input id="product_stock" readOnly value={number(tracked.stock_quantity)} />
                    </Field>
                  ) : (
                    <Field label={t('stockQuantity')} htmlFor="product_stock">
                      <Input id="product_stock" type="number" value={form.stock_quantity} onChange={(e) => setForm({ ...form, stock_quantity: e.target.value })} />
                    </Field>
                  )}
                  <Field label={t('lowStock')} htmlFor="product_low_stock">
                    <Input id="product_low_stock" type="number" value={form.low_stock_threshold} onChange={(e) => setForm({ ...form, low_stock_threshold: e.target.value })} />
                  </Field>
                </div>
              )}
            </>
          )}

          {india && (
            <Field label={t('hsnSac')} htmlFor="product_hsn" hint={t('hsnHint')}>
              <Input id="product_hsn" dir="ltr" inputMode="numeric" pattern="[0-9]{4,8}" maxLength={8} value={form.hsn_sac} onChange={(e) => setForm({ ...form, hsn_sac: e.target.value })} />
            </Field>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label={t('taxType')} htmlFor="tax_type" hint={india && form.kind === 'retail' ? t('mrpHint') : undefined}>
              <Select id="tax_type" value={form.tax_type} onChange={(e) => setForm({ ...form, tax_type: e.target.value })}>
                {/* With a tax pack, 'none' means the pack decides. */}
                <option value="none">{pack ? t('taxPackDefault') : t('taxNone')}</option>
                <option value="inclusive">{t('taxInclusive')}</option>
                <option value="exclusive">{t('taxExclusive')}</option>
              </Select>
            </Field>
            {pack ? (
              <Field label={t('taxCategory')} htmlFor="tax_category" hint={t('taxCategoryHint')}>
                <Select id="tax_category" value={form.tax_category_id} onChange={(e) => setForm({ ...form, tax_category_id: e.target.value })}>
                  <option value="">{t('taxAutomatic')}</option>
                  {pack.categories.map((category) => (
                    <option key={category.id} value={category.id}>{`${category.label} (${number(category.rate)}%)`}</option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field label={t('taxRate')} htmlFor="tax_rate">
                <Input id="tax_rate" type="number" min={0} max={100} step="0.01" value={form.tax_rate} onChange={(e) => setForm({ ...form, tax_rate: e.target.value })} disabled={form.tax_type === 'none'} />
              </Field>
            )}
          </div>
          <Button type="submit" size="lg" className="w-full">{tc('save')}</Button>
        </form>
      </Modal>
    </div>
  );
}
