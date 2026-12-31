'use client';

import axios from 'axios';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { isPhoneOk } from '@/lib/phone';
import { offers } from '@/lib/staff';
import type { Category, Product, StaffMember, StaffService } from '@/lib/types';
import { useAuthStore } from '@/store/auth';
import { PhoneInput } from '@/components/PhoneInput';
import { Button } from '@/components/ui/button';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';

const TITLES = ['stylist', 'seniorStylist', 'barber', 'beautician', 'nailArtist', 'massageTherapist', 'spaTherapist', 'receptionist'] as const;
/** The default accent colour. */
const GREEN = '#2b7550';

interface Row { offered: boolean; price: string; minutes: string }

const toForm = (member: StaffMember | null) => ({
  name: member?.name ?? '',
  phone: member?.phone ?? '',
  job_title: member?.job_title ?? '',
  colour: member?.colour ?? null,
  does_services: member?.does_services ?? true,
  category_ids: member?.category_ids ?? [],
});

const toRows = (member: StaffMember | null): Record<string, Row> => Object.fromEntries((member?.services ?? []).map((row) =>
  [row.service_id, { offered: row.offered, price: row.price === null ? '' : String(row.price), minutes: row.duration_minutes === null ? '' : String(row.duration_minutes) }]));

/** Adds a person, or changes `member`. Mount it anew for each one. */
export function PersonForm({ member, categories, products, titles, onSaved }: {
  member: StaffMember | null;
  categories: Category[];
  products: Product[];
  /** Job titles other people already have. */
  titles: string[];
  onSaved: () => void;
}) {
  const t = useTranslations('staff');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const tr = useTranslations('roles');
  const apiError = useApiError();
  const { money, moneyStep, number } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const [form, setForm] = useState(() => toForm(member));
  const [rows, setRows] = useState(() => toRows(member));
  const [version, setVersion] = useState(member?.version);
  const [theirs, setTheirs] = useState<StaffMember | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (values: Partial<typeof form>) => setForm((current) => ({ ...current, ...values }));

  const usual = (product: Product) => offers({ category_ids: form.category_ids } as StaffMember, product);
  const row = (product: Product): Row => rows[product.id] ?? { offered: usual(product), price: '', minutes: '' };
  const setRow = (product: Product, values: Partial<Row>) => setRows((current) => ({ ...current, [product.id]: { ...row(product), ...values } }));

  /** Only what differs from the service's own settings. */
  const overrides = (): StaffService[] => products.flatMap((product) => {
    const { offered, price, minutes } = row(product);
    if (offered === usual(product) && !price && !minutes) return [];
    return [{ service_id: product.id, offered, price: price ? Number(price) : null, duration_minutes: minutes ? Number(minutes) : null }];
  });

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!isPhoneOk(form.phone, country)) { toast.error(te('invalidPhone')); return; }
    setSaving(true);
    // Without the list of services, leave the saved ones as they are.
    const body = { ...form, ...(products.length ? { services: overrides() } : {}) };
    try {
      if (member) await api.put(`/staff/${member.id}`, { ...body, version });
      else await api.post('/staff', body);
      toast.success(member ? t('updated') : t('added'));
      onSaved();
    } catch (err) {
      const current = axios.isAxiosError(err) && err.response?.data?.code === 'stale' ? err.response.data.current as StaffMember : null;
      if (current) {
        // What was typed stays; saving again replaces theirs.
        setTheirs(current);
        setVersion(current.version);
      } else toast.error(apiError(err, tc('saveFailed')));
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      {theirs && (
        <Notice role="status">
          <p className="min-w-0 flex-1">
            {t('stale')} {t('theirs', { details: [theirs.name, theirs.phone, theirs.job_title].filter(Boolean).join(' · ') })}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={() => { setForm(toForm(theirs)); setRows(toRows(theirs)); setTheirs(null); }}>{t('useTheirs')}</Button>
        </Notice>
      )}
      <Field label={tc('name')} htmlFor="staff_name">
        <Input id="staff_name" value={form.name} maxLength={200} autoComplete="off" onChange={(e) => set({ name: e.target.value })} required />
      </Field>
      <Field label={tc('phone')} htmlFor="staff_phone">
        <PhoneInput id="staff_phone" value={form.phone} onChange={(phone) => set({ phone })} defaultCountry={country} />
      </Field>
      <div className="grid grid-cols-[1fr_auto] gap-3">
        <Field label={t('jobTitle')} htmlFor="staff_title">
          <Input id="staff_title" list="staff_titles" value={form.job_title} maxLength={100} autoComplete="off" onChange={(e) => set({ job_title: e.target.value })} />
          <datalist id="staff_titles">
            {[...new Set([...TITLES.map((key) => t(`titles.${key}`)), tr('manager'), ...titles])].map((title) => <option key={title} value={title} />)}
          </datalist>
        </Field>
        <Field label={t('color')} htmlFor="staff_colour">
          <input id="staff_colour" type="color" value={form.colour ?? GREEN} onChange={(e) => set({ colour: e.target.value })} className="h-9 w-16 cursor-pointer rounded-lg border border-input bg-card p-1 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30" />
        </Field>
      </div>
      <div>
        <Check id="staff_does_services" label={t('doesServices')} checked={form.does_services} onChange={(does_services) => set({ does_services })} />
        <p className="ms-6 text-xs text-muted-foreground">{t('doesServicesHint')}</p>
      </div>
      {form.does_services && categories.length > 0 && (
        <fieldset>
          <legend className="text-sm font-medium">{t('categories')}</legend>
          <p className="mb-2 text-xs text-muted-foreground">{t('categoriesHint')}</p>
          <div className="grid max-h-32 grid-cols-2 gap-2.5 overflow-y-auto rounded-xl border border-border p-3.5">
            {categories.map((category) => (
              <Check
                key={category.id}
                id={`staff_category_${category.id}`}
                label={category.name}
                checked={form.category_ids.includes(category.id)}
                onChange={(checked) => set({
                  category_ids: checked ? [...form.category_ids, category.id] : form.category_ids.filter((id) => id !== category.id),
                })}
              />
            ))}
          </div>
        </fieldset>
      )}
      {form.does_services && products.length > 0 && (
        <fieldset>
          <legend className="text-sm font-medium">{t('ownTerms')}</legend>
          <p className="mb-2 text-xs text-muted-foreground">{t('ownTermsHint')}</p>
          <div className="max-h-56 space-y-2 overflow-y-auto rounded-xl border border-border p-3">
            {products.map((product) => {
              const value = row(product);
              return (
                <div key={product.id} className="grid grid-cols-[1fr_5.5rem_4.5rem] items-center gap-2">
                  <Check id={`staff_service_${product.id}`} label={product.name} checked={value.offered} onChange={(offered) => setRow(product, { offered })} />
                  <Input
                    type="number" min={0} step={moneyStep} className="h-8 text-end" disabled={!value.offered}
                    aria-label={t('priceFor', { service: product.name })} title={money(product.price)} placeholder={String(product.price)}
                    value={value.price} onChange={(e) => setRow(product, { price: e.target.value })}
                  />
                  <Input
                    type="number" min={1} max={1440} step={1} className="h-8 text-end" disabled={!value.offered}
                    aria-label={t('minutesFor', { service: product.name })} title={tc('minutes', { count: number(product.service_duration_minutes) })}
                    placeholder={String(product.service_duration_minutes)}
                    value={value.minutes} onChange={(e) => setRow(product, { minutes: e.target.value })}
                  />
                </div>
              );
            })}
          </div>
        </fieldset>
      )}
      <Button type="submit" size="lg" className="w-full" disabled={saving}>{tc('save')}</Button>
    </form>
  );
}
