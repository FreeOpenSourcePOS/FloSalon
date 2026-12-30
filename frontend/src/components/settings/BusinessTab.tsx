'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { getCountryByCode } from '@/lib/countries';
import { useAuthStore } from '@/store/auth';
import { usePrefsStore } from '@/store/prefs';
import { CurrencySelect } from '@/components/CurrencySelect';
import { PhoneInput } from '@/components/PhoneInput';
import { CountrySelect, LanguageSelect } from '@/components/RegionSelects';
import { TimeZoneSelect } from '@/components/TimeZoneSelect';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

const FIELDS = [
  'business_name', 'business_address', 'business_phone', 'email', 'country', 'currency', 'timezone', 'language', 'business_day_start_time',
] as const;
const BILL_FLAGS = ['bill_show_name', 'bill_show_address', 'bill_show_phone', 'bill_show_gstn'] as const;

type Business = Record<(typeof FIELDS)[number], string> & Record<(typeof BILL_FLAGS)[number], boolean>;

export default function BusinessTab() {
  const t = useTranslations('business');
  const tc = useTranslations('common');
  const tr = useTranslations('region');
  const apiError = useApiError();
  const language = usePrefsStore((state) => state.language);
  const refreshTenant = useAuthStore((state) => state.refreshTenant);
  const [form, setForm] = useState<Business | null>(null);
  const [saved, setSaved] = useState<Business | null>(null);
  const set = (values: Partial<Business>) => setForm((current) => current && { ...current, ...values });

  useEffect(() => {
    api.get('/settings/business').then((res) => { setForm(res.data); setSaved(res.data); }).catch((err) => toast.error(apiError(err, tc('loadFailed'))));
  }, [apiError, tc]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form || !saved) return;
    // Amounts are stored as plain numbers, so another currency relabels them without converting.
    if (form.currency !== saved.currency && !confirm(t('currencyChange', { from: saved.currency, to: form.currency }))) return;
    try {
      const { data } = await api.put('/settings/business', Object.fromEntries([...FIELDS, ...BILL_FLAGS].map((key) => [key, form[key]])));
      setForm(data);
      setSaved(data);
      await refreshTenant();
      toast.success(tc('saved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  if (!form) return null;
  const country = getCountryByCode(form.country);
  const flagLabels = {
    bill_show_name: t('name'), bill_show_address: tc('address'), bill_show_phone: tc('phone'), bill_show_gstn: country?.taxIdLabel || t('taxId'),
  };

  return (
    <div className="max-w-2xl space-y-4">
      <Card>
        <CardContent className="pt-4">
          <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
            <Field label={t('name')} htmlFor="business_name" className="sm:col-span-2">
              <Input id="business_name" value={form.business_name} onChange={(e) => set({ business_name: e.target.value })} required />
            </Field>
            <Field label={tc('address')} htmlFor="business_address" className="sm:col-span-2">
              <Input id="business_address" value={form.business_address} onChange={(e) => set({ business_address: e.target.value })} />
            </Field>
            <Field label={tc('phone')} htmlFor="business_phone">
              <PhoneInput id="business_phone" value={form.business_phone} onChange={(business_phone) => set({ business_phone })} defaultCountry={form.country} />
            </Field>
            <Field label={tc('email')} htmlFor="business_email">
              <Input id="business_email" type="email" dir="ltr" value={form.email} onChange={(e) => set({ email: e.target.value })} />
            </Field>
            <Field label={tr('country')} htmlFor="business_country">
              <CountrySelect
                id="business_country"
                value={form.country}
                onChange={(code) => { const next = getCountryByCode(code)!; set({ country: code, currency: next.currency, timezone: next.timezone }); }}
              />
            </Field>
            <Field label={tr('currency')} htmlFor="business_currency">
              <CurrencySelect id="business_currency" value={form.currency} recommendedCurrency={country?.currency} locale={language} onChange={(currency) => set({ currency })} />
            </Field>
            <Field label={tr('timezone')} htmlFor="business_timezone">
              <TimeZoneSelect id="business_timezone" value={form.timezone} onChange={(timezone) => set({ timezone })} />
            </Field>
            <Field label={tr('language')} htmlFor="business_language">
              <LanguageSelect id="business_language" value={form.language} onChange={(value) => set({ language: value })} />
            </Field>
            <Field label={t('dayStart')} htmlFor="business_day_start" hint={t('dayStartHint')} className="sm:col-span-2">
              <Input id="business_day_start" type="time" className="max-w-40" value={form.business_day_start_time} onChange={(e) => set({ business_day_start_time: e.target.value })} required />
            </Field>
            <fieldset className="space-y-2 sm:col-span-2">
              <legend className="mb-1 text-sm font-medium">{t('showOnBill')}</legend>
              {BILL_FLAGS.map((flag) => <Check key={flag} id={flag} label={flagLabels[flag]} checked={form[flag]} onChange={(checked) => set({ [flag]: checked })} />)}
            </fieldset>
            <div className="sm:col-span-2"><Button type="submit">{tc('save')}</Button></div>
          </form>
        </CardContent>
      </Card>
      <OfflineModeCard />
    </div>
  );
}

function OfflineModeCard() {
  const t = useTranslations('business');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [enabled, setEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    api.get('/settings/offline-mode').then((res) => setEnabled(res.data.enabled)).catch(() => {});
  }, []);

  async function change(next: boolean) {
    try {
      const { data } = await api.put('/settings/offline-mode', { enabled: next });
      setEnabled(data.enabled);
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  return (
    <Card>
      <CardContent className="pt-4">
        <Check id="offline_mode" label={t('offlineMode')} checked={enabled === true} disabled={enabled === null} onChange={(next) => void change(next)} />
        <p className="mt-1 text-xs text-[var(--muted-foreground)]">{t('offlineModeHint')}</p>
      </CardContent>
    </Card>
  );
}
