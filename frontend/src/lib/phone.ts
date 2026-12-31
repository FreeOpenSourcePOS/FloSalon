import { getExampleNumber, parseIncompletePhoneNumber, parsePhoneNumber, type CountryCode } from 'libphonenumber-js';
import examples from 'libphonenumber-js/mobile/examples';
import { dialCodeFor, parsePhoneParts, stripPhoneDigits } from '@shared/phone';

export { dialCodeFor };

/** E.164 for a valid number, otherwise null. */
export function toE164(value: string, country: string): string | null {
  return parsePhoneParts(value, country, { allowE164WithoutDefaultCountry: true })?.e164 ?? null;
}

/** Empty counts as valid; check required numbers separately. */
export function isPhoneOk(value: string, country: string): boolean {
  return !value.trim() || toE164(value, country) !== null;
}

/** A mobile number as it is typed after the dial code, such as `81234 56789` for India. */
export function phoneExample(country: string): string {
  const example = getExampleNumber(country as CountryCode, examples);
  return example ? example.formatInternational().slice(example.countryCallingCode.length + 1).trim() : '';
}

/** Drops what no phone number has, such as letters, and turns Arabic and Persian digits into 0 to 9. */
export function cleanPhone(text: string): string {
  return Array.from(text, (char) => (/[\s().-]/.test(char) ? char : parseIncompletePhoneNumber(char))).join('');
}

/** What is wrong with a number typed for a country, or null. An empty one is fine. */
export function phoneProblem(national: string, country: string): 'long' | 'short' | 'invalid' | null {
  const digits = stripPhoneDigits(national).length;
  if (!digits || toE164(national, country)) return null;
  const dialCode = national.trim().startsWith('+') ? stripPhoneDigits(dialCodeFor(country)).length : 0;
  const expected = stripPhoneDigits(phoneExample(country)).length;
  if (!expected) return 'invalid';
  return digits - dialCode > expected ? 'long' : digits - dialCode < expected ? 'short' : 'invalid';
}

/** Splits a stored number into the country and the national part shown in the input. */
export function splitPhone(value: string, fallbackCountry: string): { country: string; national: string } {
  if (!value) return { country: fallbackCountry, national: '' };
  try {
    const parsed = parsePhoneNumber(value, fallbackCountry as CountryCode);
    return { country: parsed.country || fallbackCountry, national: parsed.nationalNumber };
  } catch {
    return { country: fallbackCountry, national: value };
  }
}

/** What the input reports: E.164 when valid, else the dial code and digits so validation can reject it. */
export function joinPhone(country: string, national: string): string {
  const digits = stripPhoneDigits(national);
  if (!digits) return '';
  return toE164(national, country) ?? `${dialCodeFor(country)}${digits}`;
}
