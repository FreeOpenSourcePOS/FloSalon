'use client';

import type { AuditEntry } from '@shared/money-types';
import { ROLE_KEYS } from '@shared/permissions';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { useMethodName } from '../cash/Report';

type Values = Record<string, unknown>;
export type LogEntry = Omit<AuditEntry, 'before' | 'after'> & {
  before: Values | null; after: Values | null; subject: string | null; approver: string | null;
};
/** `before` is there only when the value changed from one to another, or was only there before. */
export interface Change { key: string; label: string; before?: string; after?: string }
interface Service { service: string; price: number | null; duration_minutes: number | null; offered: boolean }

const FLAGS = ['tax_registered', 'loyalty_enabled', 'does_services', 'sign_in', 'pin_set', 'enabled', 'all'];
/** The server keeps these out of the log and only says that they changed. */
const HIDDEN = ['[REDACTED]', '[changed]'];
/** Written as the server's own ids, which say nothing to a person. */
const OPAQUE = ['category_ids'];
const isRole = (key: string) => (ROLE_KEYS as readonly string[]).includes(key);
const words = (key: string) => key.replace(/[._]/g, ' ').replace(/^./, (first) => first.toUpperCase());

/** Log entries in the words of the screen. */
export function useDescribe() {
  const t = useTranslations('audit');
  const tr = useTranslations('roles');
  const tc = useTranslations('common');
  const { money, number } = useFormat();
  const methodName = useMethodName();
  // Names come from the log itself, so a newer one may have no text yet.
  const known = (key: string, otherwise: string) => (t.has(key as never) ? t(key as never) : words(otherwise));

  const role = (value: unknown) => (isRole(String(value)) ? tr(value as 'owner') : String(value));
  const label = (key: string) => (isRole(key) ? role(key) : known(`field.${key}`, key));

  function value(key: string, given: unknown): string {
    if (given === null || given === undefined || given === '' || (Array.isArray(given) && !given.length)) return t('value.empty');
    if (FLAGS.includes(key)) return [true, 'true', 1, '1'].includes(given as never) ? t('value.yes') : t('value.no');
    if (key === 'role') return role(given);
    if (isRole(key) || key === 'percent') return `${number(Number(given))}%`;
    if (key === 'price') return money(Number(given));
    if (key === 'method') return methodName(String(given));
    if (key === 'methods') return (given as string[]).map(methodName).join(', ');
    if (key === 'type' || key === 'tax_scheme') return known(`value.${given}`, String(given));
    if (key === 'services') {
      return (given as Service[]).map((one) => [
        one.service,
        !one.offered && t('value.notOffered'),
        one.price !== null && money(one.price),
        one.duration_minutes !== null && tc('minutes', { count: one.duration_minutes }),
      ].filter(Boolean).join(' · ')).join('; ');
    }
    return typeof given === 'number' ? number(given) : String(given);
  }

  function changes({ before, after }: LogEntry): Change[] {
    const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
    return keys.flatMap((key): Change[] => {
      const had = !!before && key in before;
      const has = !!after && key in after;
      const [from, to] = [before?.[key], after?.[key]];
      // A name on one side only says whose record it was, which the row already shows.
      if (had && has ? JSON.stringify(from) === JSON.stringify(to) && !HIDDEN.includes(String(to)) : key === 'name') return [];
      if (HIDDEN.includes(String(from)) || HIDDEN.includes(String(to)) || OPAQUE.includes(key)) {
        return [{ key, label: label(key), after: t('value.changed') }];
      }
      if (had && has) return [{ key, label: label(key), before: value(key, from), after: value(key, to) }];
      const only = had ? from : to;
      if (only === null || only === undefined) return [];
      return [{ key, label: label(key), ...(had ? { before: value(key, only) } : { after: value(key, only) }) }];
    });
  }

  return { actionName: (action: string) => known(`did.${action}`, action), role, changes };
}
