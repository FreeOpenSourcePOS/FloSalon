'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { joinPhone, phoneExample, splitPhone, toE164 } from '@/lib/phone';
import { CountryPicker } from '@/components/CountryPicker';
import { Input } from '@/components/ui/input';

interface PhoneInputProps {
  id?: string;
  value: string;
  /** Gets E.164 for a valid number, '' when empty, else the unfinished number. */
  onChange: (value: string) => void;
  defaultCountry: string;
  required?: boolean;
  /** Names the field where there is no visible label. Without it the box shows an example number. */
  placeholder?: string;
}

export function PhoneInput({ id, value, onChange, defaultCountry, required, placeholder }: PhoneInputProps) {
  const t = useTranslations('common');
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

  // A number that was wrong for the old default country may be right for the new one.
  const lastDefault = useRef(defaultCountry);
  useEffect(() => {
    const previous = lastDefault.current;
    lastDefault.current = defaultCountry;
    if (previous === defaultCountry || picked || !parts.national || parts.country !== previous) return;
    if (!toE164(parts.national, previous)) report(defaultCountry, parts.national);
  });

  return (
    <div className="flex gap-2" dir="ltr">
      <CountryPicker label={t('countryCode')} dialCodes value={country} onChange={(code) => { setPicked(true); report(code, parts.national); }} />
      <Input
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="off"
        aria-label={placeholder ?? t('phone')}
        placeholder={placeholder ?? phoneExample(country)}
        value={parts.national}
        onChange={(event) => report(country, event.target.value)}
        required={required}
        className="min-w-0"
      />
    </div>
  );
}
