'use client';

import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { cleanPhone, joinPhone, phoneExample, phoneProblem, splitPhone, toE164 } from '@/lib/phone';
import { CountryPicker } from '@/components/CountryPicker';
import { useHasNotePlace, WithNote } from '@/components/ui/field-check';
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
  const tk = useTranslations('checks');
  const hasNotePlace = useHasNotePlace();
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

  const problem = phoneProblem(parts.national, country);
  // Isolated, so the number keeps its order inside right-to-left text.
  const example = `\u2066${phoneExample(country)}\u2069`;
  const message = problem === 'long' ? tk('phoneLong', { example })
    : problem === 'short' ? tk('phoneShort', { example })
    : problem ? tk('phoneInvalid', { example }) : undefined;

  const control = (
    <div className="flex gap-2" dir="ltr">
      <CountryPicker label={t('countryCode')} dialCodes value={country} onChange={(code) => { setPicked(true); report(code, parts.national); }} />
      <div className="relative min-w-0 flex-1">
        <Input
          id={id}
          type="tel"
          inputMode="tel"
          autoComplete="off"
          aria-label={placeholder ?? t('phone')}
          placeholder={placeholder ?? phoneExample(country)}
          value={parts.national}
          onChange={(event) => report(country, cleanPhone(event.target.value))}
          problem={message}
          early={problem === 'long'}
          required={required}
          className="pe-8"
        />
        {parts.national && !problem && <Check aria-hidden="true" className="pointer-events-none absolute inset-y-0 end-2.5 my-auto size-4 text-emerald-700 dark:text-emerald-400" />}
      </div>
    </div>
  );
  return hasNotePlace ? control : <div><WithNote id={id}>{control}</WithNote></div>;
}
