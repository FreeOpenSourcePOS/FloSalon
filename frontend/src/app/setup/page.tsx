'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { PASSWORD_MIN_LENGTH } from '@shared/password-policy';
import { useApiError } from '@/hooks/useApiError';
import { COUNTRIES, getCountryByCode } from '@/lib/countries';
import { isPhoneOk } from '@/lib/phone';
import { useAuthStore } from '@/store/auth';
import { usePrefsStore } from '@/store/prefs';
import { Brand } from '@/components/Brand';
import { CurrencySelect } from '@/components/CurrencySelect';
import { PhoneInput } from '@/components/PhoneInput';
import { CountrySelect, LanguageSelect } from '@/components/RegionSelects';
import { TimeZoneSelect } from '@/components/TimeZoneSelect';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

/** The country this computer's time zone belongs to, or its locale's region. */
function guessCountry() {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const region = new Intl.Locale(navigator.language).region;
  return COUNTRIES.find((country) => country.timezone === timezone) ?? getCountryByCode(region || '') ?? COUNTRIES[0];
}

export default function SetupPage() {
  const t = useTranslations('setup');
  const tr = useTranslations('region');
  const te = useTranslations('errors');
  const apiError = useApiError();
  const setup = useAuthStore((state) => state.setup);
  const { language, apply } = usePrefsStore();
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState(() => {
    const country = guessCountry();
    return {
      business_name: '', name: '', email: '', phone: '', password: '',
      country: country.code, currency: country.currency, timezone: country.timezone,
    };
  });
  const set = (values: Partial<typeof form>) => setForm((current) => ({ ...current, ...values }));

  function changeCountry(code: string) {
    const country = getCountryByCode(code)!;
    set({ country: code, currency: country.currency, timezone: country.timezone });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isPhoneOk(form.phone, form.country)) {
      toast.error(te('invalidPhone'));
      return;
    }
    setLoading(true);
    try {
      await setup({ ...form, language });
      toast.success(t('done'));
    } catch (err) {
      toast.error(apiError(err, t('failed')));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <Card className="w-full max-w-xl">
        <CardContent className="pt-6">
          <Brand />
          <h1 className="text-lg font-semibold">{t('title')}</h1>
          <p className="mb-6 text-sm text-[var(--muted-foreground)]">{t('subtitle')}</p>
          <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2">
            <Field label={tr('language')} htmlFor="language">
              <LanguageSelect id="language" value={language} onChange={(value) => void apply({ language: value })} />
            </Field>
            <Field label={tr('country')} htmlFor="country">
              <CountrySelect id="country" value={form.country} onChange={changeCountry} />
            </Field>
            <Field label={tr('currency')} htmlFor="currency">
              <CurrencySelect id="currency" value={form.currency} recommendedCurrency={getCountryByCode(form.country)?.currency} locale={language} onChange={(currency) => set({ currency })} />
            </Field>
            <Field label={tr('timezone')} htmlFor="timezone">
              <TimeZoneSelect id="timezone" value={form.timezone} onChange={(timezone) => set({ timezone })} />
            </Field>
            <Field label={t('salonName')} htmlFor="business_name" className="sm:col-span-2">
              <Input id="business_name" value={form.business_name} onChange={(e) => set({ business_name: e.target.value })} required autoFocus />
            </Field>
            <Field label={t('yourName')} htmlFor="name">
              <Input id="name" autoComplete="name" value={form.name} onChange={(e) => set({ name: e.target.value })} required />
            </Field>
            <Field label={t('phone')} htmlFor="phone">
              <PhoneInput id="phone" value={form.phone} onChange={(phone) => set({ phone })} defaultCountry={form.country} />
            </Field>
            <Field label={t('email')} htmlFor="email">
              <Input id="email" type="email" dir="ltr" autoComplete="email" value={form.email} onChange={(e) => set({ email: e.target.value })} required />
            </Field>
            <Field label={t('password')} htmlFor="password">
              <Input id="password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => set({ password: e.target.value })} required minLength={PASSWORD_MIN_LENGTH} />
            </Field>
            <p className="text-xs text-[var(--muted-foreground)] sm:col-span-2">{t('signInHint')}</p>
            <Button type="submit" className="w-full sm:col-span-2" disabled={loading}>
              {loading ? t('creating') : t('create')}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
