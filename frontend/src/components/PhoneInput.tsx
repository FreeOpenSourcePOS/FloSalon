'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { COUNTRIES, getLocalizedCountryName, sortCountriesByLocalizedName } from '@/lib/countries';
import { LANGUAGES } from '@/lib/i18n/languages';
import { dialCodeFor, joinPhone, splitPhone } from '@/lib/phone';
import { usePrefsStore } from '@/store/prefs';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';

interface PhoneInputProps {
  id?: string;
  value: string;
  /** Gets E.164 for a valid number, '' when empty, else the unfinished number. */
  onChange: (value: string) => void;
  defaultCountry: string;
  required?: boolean;
}

export function PhoneInput({ id, value, onChange, defaultCountry, required }: PhoneInputProps) {
  const t = useTranslations('common');
  const locale = LANGUAGES[usePrefsStore((state) => state.language)].locale;
  const [parts, setParts] = useState(() => splitPhone(value, defaultCountry));
  const [picked, setPicked] = useState(false);
  const reported = useRef(value);

  // The parent loaded another record or cleared the form.
  useEffect(() => {
    if (value === reported.current) return;
    reported.current = value;
    setParts(splitPhone(value, defaultCountry));
    setPicked(false);
  }, [value, defaultCountry]);

  const country = parts.national || picked ? parts.country : defaultCountry;

  const report = (nextCountry: string, national: string) => {
    const trimmed = national.trim();
    // A pasted international number brings its own country.
    const next = trimmed.startsWith('+') && joinPhone(nextCountry, trimmed) === `+${trimmed.replace(/\D/g, '')}`
      ? splitPhone(trimmed, nextCountry)
      : { country: nextCountry, national };
    setParts(next);
    reported.current = joinPhone(next.country, next.national);
    onChange(reported.current);
  };

  const options = useMemo(
    () => sortCountriesByLocalizedName(COUNTRIES, locale).map((entry) => (
      <option key={entry.code} value={entry.code}>{`${dialCodeFor(entry.code)} ${getLocalizedCountryName(entry.code, locale)}`}</option>
    )),
    [locale],
  );

  return (
    <div className="flex gap-2" dir="ltr">
      <Select
        value={country}
        onChange={(event) => { setPicked(true); report(event.target.value, parts.national); }}
        aria-label={t('countryCode')}
        className="w-28 shrink-0"
      >
        {options}
      </Select>
      <Input
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="off"
        aria-label={t('phone')}
        value={parts.national}
        onChange={(event) => report(country, event.target.value)}
        required={required}
        className="min-w-0"
      />
    </div>
  );
}
