'use client';

import { useMemo } from 'react';
import { COUNTRIES, getLocalizedCountryName, sortCountriesByLocalizedName } from '@/lib/countries';
import { LANGUAGES, type Language } from '@/lib/i18n/languages';
import { usePrefsStore } from '@/store/prefs';
import { Select } from '@/components/ui/select';

interface SelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
}

export function CountrySelect({ id, value, onChange }: SelectProps) {
  const locale = LANGUAGES[usePrefsStore((state) => state.language)].locale;
  const options = useMemo(
    () => sortCountriesByLocalizedName(COUNTRIES, locale).map((country) => (
      <option key={country.code} value={country.code}>{getLocalizedCountryName(country.code, locale)}</option>
    )),
    [locale],
  );
  return <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>{options}</Select>;
}

export function LanguageSelect({ id, value, onChange }: SelectProps) {
  return (
    <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
      {(Object.keys(LANGUAGES) as Language[]).map((key) => (
        <option key={key} value={key} lang={LANGUAGES[key].locale}>{LANGUAGES[key].nativeName}</option>
      ))}
    </Select>
  );
}
