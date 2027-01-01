'use client';

import { Store } from 'lucide-react';
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { getCountryByCode } from '@/lib/countries';
import { useAuthStore, useCan } from '@/store/auth';
import { usePrefsStore } from '@/store/prefs';
import { CountryPicker } from '@/components/CountryPicker';
import { CurrencySelect } from '@/components/CurrencySelect';
import { PhoneInput } from '@/components/PhoneInput';
import RecoveryPinCard from '@/components/settings/RecoveryPinCard';
import { LanguageSelect } from '@/components/RegionSelects';
import { TimeZoneSelect } from '@/components/TimeZoneSelect';
import { Button } from '@/components/ui/button';
import { Card, Section } from '@/components/ui/card';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { SwitchRow } from '@/components/ui/switch';

const FIELDS = [
  'business_name', 'business_address', 'business_phone', 'email', 'country', 'currency', 'timezone', 'language', 'business_day_start_time',
] as const;
const BILL_FLAGS = ['bill_show_name', 'bill_show_address', 'bill_show_phone', 'bill_show_gstn'] as const;

type Business = Record<(typeof FIELDS)[number], string> & Record<(typeof BILL_FLAGS)[number], boolean>;

export default function BusinessTab() {
  const t = useTranslations('business');
  const tc = useTranslations('common');
  const tr = useTranslations('region');
  const ts = useTranslations('settings');
  const apiError = useApiError();
  const language = usePrefsStore((state) => state.language);
  const refreshTenant = useAuthStore((state) => state.refreshTenant);
  const isOwner = useAuthStore((state) => state.user?.role === 'owner');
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

  if (!form) return <Skeleton className="h-96 rounded-2xl" />;
  const country = getCountryByCode(form.country);
  const flagLabels = {
    bill_show_name: t('name'), bill_show_address: tc('address'), bill_show_phone: tc('phone'), bill_show_gstn: country?.taxIdLabel || t('taxId'),
  };

  return (
    <div className="space-y-5">
      <Section icon={Store} color="accent" title={ts('tabs.business')}>
        <form onSubmit={save} className="grid gap-4 p-5 sm:grid-cols-2">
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
            <CountryPicker
              id="business_country"
              label={tr('country')}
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
          <fieldset className="grid gap-2.5 sm:col-span-2 sm:grid-cols-2">
            <legend className="mb-2.5 text-sm font-medium">{t('showOnBill')}</legend>
            {BILL_FLAGS.map((flag) => <Check key={flag} id={flag} label={flagLabels[flag]} checked={form[flag]} onChange={(checked) => set({ [flag]: checked })} />)}
          </fieldset>
          <div className="sm:col-span-2"><Button type="submit">{tc('save')}</Button></div>
        </form>
      </Section>
      {isOwner && <RecoveryPinCard />}
      <NetworkAccessCard />
      <OfflineModeCard />
    </div>
  );
}

/** Off by default; only the owner sees the switch. */
function NetworkAccessCard() {
  const t = useTranslations('business');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const allowed = useCan('network.manage');
  const tm = useTranslations('myday');
  const [access, setAccess] = useState<{ enabled: boolean; addresses: string[]; phone?: { address: string; qr_data_url: string } } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (allowed) api.get('/settings/network-access').then((res) => setAccess(res.data)).catch(() => {});
  }, [allowed]);

  async function change(enabled: boolean) {
    setBusy(true);
    try {
      const { data } = await api.put('/settings/network-access', { enabled });
      setAccess(data);
      toast.success(tc('saved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) return null;
  return (
    <Card className="space-y-3 p-5">
      <SwitchRow id="network_access" label={t('networkAccess')} hint={t('networkAccessHint')} checked={access?.enabled === true} disabled={!access || busy} onChange={(next) => void change(next)} />
      {access?.enabled && (
        <div className="text-sm">
          <p className="text-muted-foreground">{t('networkAddresses')}</p>
          <ul>{access.addresses.map((address) => <li key={address}><bdi dir="ltr" className="select-all font-medium">{address}</bdi></li>)}</ul>
        </div>
      )}
      {access?.enabled && access.phone && (
        <figure className="space-y-2 text-sm">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data URL from the server */}
          <img src={access.phone.qr_data_url} alt={tm('qr')} className="size-48 max-w-full rounded-lg border border-border" />
          <figcaption className="space-y-1">
            <bdi dir="ltr" className="block break-all font-medium">{access.phone.address}</bdi>
            <p className="text-muted-foreground">{tm('guests')}</p>
          </figcaption>
        </figure>
      )}
    </Card>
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
    <Card className="p-5">
      <SwitchRow id="offline_mode" label={t('offlineMode')} hint={t('offlineModeHint')} checked={enabled === true} disabled={enabled === null} onChange={(next) => void change(next)} />
    </Card>
  );
}
