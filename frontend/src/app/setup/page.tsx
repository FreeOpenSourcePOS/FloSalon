'use client';

import { CircleAlert } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { PASSWORD_MIN_LENGTH } from '@shared/password-policy';
import { STARTING_DATA, TERMS_LINKS, validateRecoveryPin, type StartingData } from '@shared/signup';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { COUNTRIES, getCountryByCode } from '@/lib/countries';
import { isPhoneOk } from '@/lib/phone';
import { useAuthStore } from '@/store/auth';
import { useBackupStore } from '@/store/backup';
import { usePrefsStore } from '@/store/prefs';
import { AuthScreen } from '@/components/AuthScreen';
import { CurrencySelect } from '@/components/CurrencySelect';
import { CountryPicker } from '@/components/CountryPicker';
import { PhoneInput } from '@/components/PhoneInput';
import { RecoveryPinFields } from '@/components/RecoveryPinFields';
import { LanguageSelect } from '@/components/RegionSelects';
import { TimeZoneSelect } from '@/components/TimeZoneSelect';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';

/** Chromium still uses some old time zone names, such as Asia/Calcutta for Asia/Kolkata. */
const browserZone = (timeZone?: string) => new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;

/** The country this computer's time zone belongs to, or its locale's region. */
function guessCountry() {
  const timezone = browserZone();
  const region = new Intl.Locale(navigator.language).region;
  return COUNTRIES.find((country) => browserZone(country.timezone) === timezone) ?? getCountryByCode(region || '') ?? COUNTRIES[0];
}

const DATA_LABELS = {
  starter: { label: 'dataStarter', hint: 'dataStarterHint' },
  demo: { label: 'dataDemo', hint: 'dataDemoHint' },
  empty: { label: 'dataEmpty', hint: 'dataEmptyHint' },
} as const;

export default function SetupPage() {
  const t = useTranslations('setup');
  // In a store, so that File > Restore Backup can switch to it.
  const mode = useBackupStore((state) => state.setupMode);
  const setMode = (setupMode: 'new' | 'restore') => useBackupStore.setState({ setupMode });

  return (
    <AuthScreen title={t('title')} subtitle={t('subtitle')} className="max-w-2xl">
      <Segmented
        label={t('title')}
        value={mode}
        onChange={setMode}
        options={[{ value: 'new', label: t('modeNew') }, { value: 'restore', label: t('modeRestore') }]}
        className="mb-5 flex w-full"
      />
      {/* Kept mounted, so a look at the other choice loses nothing typed. */}
      <div hidden={mode !== 'new'}><NewSalonForm /></div>
      {mode === 'restore' && <RestoreForm />}
    </AuthScreen>
  );
}

function LanguageField() {
  const tr = useTranslations('region');
  const { language, apply } = usePrefsStore();
  return (
    <Field label={tr('language')} htmlFor="language">
      <LanguageSelect id="language" value={language} onChange={(value) => void apply({ language: value })} />
    </Field>
  );
}

function RestoreForm() {
  const t = useTranslations('setup');
  const apiError = useApiError();
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setLoading(true);
    try {
      await api.post('/auth/setup/restore', file, { headers: { 'Content-Type': 'application/octet-stream' } });
      // A full load, so that the language and look come from the restored salon.
      window.location.replace('/auth/login?restored=1');
    } catch (err) {
      toast.error(apiError(err, t('failed')));
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-4">
      <LanguageField />
      <Field label={t('backupFile')} htmlFor="backup" hint={t('restoreHint')}>
        <Input id="backup" type="file" accept=".db" required className="py-1.5" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </Field>
      <Button type="submit" size="xl" className="w-full" disabled={loading}>
        {loading ? t('restoring') : t('modeRestore')}
      </Button>
    </form>
  );
}

function NewSalonForm() {
  const t = useTranslations('setup');
  const tr = useTranslations('region');
  const te = useTranslations('errors');
  const tp = useTranslations('recovery');
  const apiError = useApiError();
  const setup = useAuthStore((state) => state.setup);
  const language = usePrefsStore((state) => state.language);
  const [loading, setLoading] = useState(false);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [termsMissing, setTermsMissing] = useState(false);
  const [startingData, setStartingData] = useState<StartingData>('starter');
  const [form, setForm] = useState(() => {
    const country = guessCountry();
    return {
      business_name: '', name: '', email: '', phone: '', password: '', recovery_pin: '',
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
    // The fields show these too; this stops a value that nobody typed into the field.
    if (form.password !== confirmPassword) return void toast.error(t('passwordMismatch'));
    if (!validateRecoveryPin(form.recovery_pin) || form.recovery_pin !== confirmPin) return void toast.error(tp('pinMismatch'));
    if (!accepted) return setTermsMissing(true);
    setLoading(true);
    try {
      await setup({ ...form, language, terms_accepted: accepted, starting_data: startingData });
      toast.success(t('done'));
    } catch (err) {
      toast.error(apiError(err, t('failed')));
    } finally {
      setLoading(false);
    }
  }

  const link = (href: string) => function TermsLink(text: React.ReactNode) {
    return <a href={href} target="_blank" rel="noopener noreferrer" className="rounded-sm text-accent-foreground underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">{text}</a>;
  };

  return (
    <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-2">
      <LanguageField />
      <Field label={tr('country')} htmlFor="country">
        <CountryPicker id="country" label={tr('country')} value={form.country} onChange={changeCountry} />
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
      <Field label={t('email')} htmlFor="email" className="sm:col-span-2" hint={t('signInHint')}>
        <Input id="email" type="email" dir="ltr" autoComplete="email" value={form.email} onChange={(e) => set({ email: e.target.value })} required />
      </Field>
      <Field label={t('password')} htmlFor="password">
        <Input id="password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => set({ password: e.target.value })} required minLength={PASSWORD_MIN_LENGTH} />
      </Field>
      <Field label={t('confirmPassword')} htmlFor="confirm_password">
        <Input id="confirm_password" type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required
          problem={confirmPassword && confirmPassword !== form.password ? t('passwordMismatch') : undefined} />
      </Field>
      <RecoveryPinFields pin={form.recovery_pin} confirm={confirmPin} onPin={(recovery_pin) => set({ recovery_pin })} onConfirm={setConfirmPin} />
      <div className="sm:col-span-2">
        <p className="mb-1.5 text-sm font-medium">{t('startingData')}</p>
        <Segmented label={t('startingData')} value={startingData} onChange={setStartingData} className="flex flex-wrap"
          options={STARTING_DATA.map((value) => ({ value, label: t(DATA_LABELS[value].label) }))} />
        <p className="mt-1 text-xs text-muted-foreground">{t(DATA_LABELS[startingData].hint)}</p>
      </div>
      <div className="sm:col-span-2">
        <div className="flex items-start gap-2">
          <input type="checkbox" id="terms" checked={accepted} aria-labelledby="terms-text" aria-describedby="terms-note"
            onChange={(e) => { setAccepted(e.target.checked); setTermsMissing(false); }}
            className="mt-0.5 h-4 w-4 shrink-0 accent-primary outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
          {/* Not inside one <label>: a click on a link must not tick the box. */}
          <p id="terms-text" className="text-sm">{t.rich('terms', { terms: link(TERMS_LINKS.terms), privacy: link(TERMS_LINKS.privacy), disclaimer: link(TERMS_LINKS.disclaimer) })}</p>
        </div>
        <div id="terms-note" aria-live="polite">
          {termsMissing && (
            <p className="mt-1 flex gap-1 text-xs font-medium text-destructive">
              <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
              <span>{t('termsRequired')}</span>
            </p>
          )}
        </div>
      </div>
      <Button type="submit" size="xl" className="w-full sm:col-span-2" disabled={loading}>
        {loading ? t('creating') : t('create')}
      </Button>
    </form>
  );
}
