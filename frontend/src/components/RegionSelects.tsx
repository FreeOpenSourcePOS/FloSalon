'use client';

import { LANGUAGES, type Language } from '@/lib/i18n/languages';
import { Select } from '@/components/ui/select';

interface SelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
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
