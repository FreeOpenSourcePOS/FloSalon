'use client';

import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import type { Product, Category, TaxPack } from '@/lib/types';
import { useCan } from '@/store/auth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { Modal } from '@/components/ui/modal';
import { Plus } from 'lucide-react';
import toast from 'react-hot-toast';

const EMPTY_FORM = {
  name: '', category_id: '', price: '', kind: 'service', service_duration_minutes: '30',
  sku: '', stock_quantity: '', low_stock_threshold: '5', track_inventory: false,
  tax_type: 'none', tax_rate: '0', tax_category_id: '',
};

export default function ServicesPage() {
  const t = useTranslations('products');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { money, number, moneyStep } = useFormat();
  const canSeeTax = useCan('tax.manage');
  const [pack, setPack] = useState<TaxPack | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);

  const load = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([api.get('/products'), api.get('/categories')]);
      setProducts(p.data.products);
      setCategories(c.data.categories);
    } catch (err) {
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
      tax_category_id: p.tax_category_id || '',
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
      stock_quantity: !isService ? Number(form.stock_quantity) || 0 : 0,
      low_stock_threshold: !isService ? Number(form.low_stock_threshold) || 5 : 5,
      tax_type: form.tax_type,
      tax_rate: Number(form.tax_rate) || 0,
      tax_category_id: form.tax_category_id || null,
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
    <div>
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <Button onClick={openCreate}>
          <Plus className="h-4 w-4" /> {tc('add')}
        </Button>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table className="w-full text-sm">
          <thead className="bg-[var(--secondary)]">
            <tr>
              <th className="p-3 text-start">{tc('name')}</th>
              <th className="p-3 text-start">{t('type')}</th>
              <th className="p-3 text-start">{t('category')}</th>
              <th className="p-3 text-start">{t('price')}</th>
              <th className="p-3 text-start">{t('details')}</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.id} className="border-t border-[var(--border)] hover:bg-[var(--secondary)]">
                <td className="p-3 font-medium">{p.name}</td>
                <td className="p-3">
                  <Badge tone={p.kind === 'service' ? 'accent' : 'neutral'}>{p.kind === 'service' ? tc('service') : tc('retail')}</Badge>
                </td>
                <td className="p-3">{p.category?.name || '—'}</td>
                <td className="p-3">{money(p.price)}</td>
                <td className="p-3 text-[var(--muted-foreground)]">
                  {p.kind === 'service' ? tc('minutes', { count: number(p.service_duration_minutes) }) : (p.track_inventory === 1 ? t('inStock', { count: number(p.stock_quantity) }) : '—')}
                </td>
                <td className="p-3 text-end space-x-3 whitespace-nowrap rtl:space-x-reverse">
                  <button className="text-sm underline" onClick={() => openEdit(p)}>{tc('edit')}</button>
                  <button className="text-sm underline text-[var(--destructive)]" onClick={() => handleDelete(p.id)}>{tc('delete')}</button>
                </td>
              </tr>
            ))}
            {products.length === 0 && (
              <tr><td colSpan={6} className="p-6 text-center text-[var(--muted-foreground)]">{t('empty')}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? t('edit') : t('add')}>
        <form onSubmit={handleSubmit} className="space-y-3">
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
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </Field>
            <Field label={t('price')} htmlFor="product_price">
              <Input id="product_price" type="number" min={0} step={moneyStep} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} required />
            </Field>
          </div>

          {form.kind === 'service' ? (
            <Field label={t('duration')} htmlFor="product_duration">
              <Input id="product_duration" type="number" value={form.service_duration_minutes} onChange={(e) => setForm({ ...form, service_duration_minutes: e.target.value })} required />
            </Field>
          ) : (
            <>
              <Field label="SKU" htmlFor="product_sku">
                <Input id="product_sku" value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
              </Field>
              <div className="flex items-center gap-2">
                <input type="checkbox" id="track_inventory" checked={form.track_inventory} onChange={(e) => setForm({ ...form, track_inventory: e.target.checked })} />
                <Label htmlFor="track_inventory" className="!mb-0">{t('trackStock')}</Label>
              </div>
              {form.track_inventory && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label={t('stockQuantity')} htmlFor="product_stock">
                    <Input id="product_stock" type="number" value={form.stock_quantity} onChange={(e) => setForm({ ...form, stock_quantity: e.target.value })} />
                  </Field>
                  <Field label={t('lowStock')} htmlFor="product_low_stock">
                    <Input id="product_low_stock" type="number" value={form.low_stock_threshold} onChange={(e) => setForm({ ...form, low_stock_threshold: e.target.value })} />
                  </Field>
                </div>
              )}
            </>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label={t('taxType')} htmlFor="tax_type">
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
          <Button type="submit" className="w-full">{tc('save')}</Button>
        </form>
      </Modal>
    </div>
  );
}
