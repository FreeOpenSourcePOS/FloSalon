'use client';

import type { AuditEntry } from '@shared/money-types';
import { ROLE_KEYS } from '@shared/permissions';
import { useTranslations } from 'use-intl';
import { REASON_KEYS } from '@/components/refunds/RefundDialog';
import { useFormat } from '@/hooks/useFormat';
import { useMethodName } from '@/components/tickets/useMethodName';

type Values = Record<string, unknown>;
export type LogEntry = Omit<AuditEntry, 'before' | 'after'> & {
  before: Values | null; after: Values | null; subject: string | null; approver: string | null;
};
/** `before` is there only when the value changed from one to another, or was only there before. */
export interface Change { key: string; label: string; before?: string; after?: string }
interface Service { service: string; price: number | null; duration_minutes: number | null; offered: boolean }

const FLAGS = ['tax_registered', 'loyalty_enabled', 'does_services', 'sign_in', 'pin_set', 'enabled', 'all', 'is_active'];
/** Written as one of a few words. */
const CHOICES = ['type', 'tax_scheme', 'target', 'base', 'tax_when_package', 'tax_when_membership', 'tax_when_voucher', 'commission_prepaid'];
/** The server keeps these out of the log and only says that they changed. */
const HIDDEN = ['[REDACTED]', '[changed]'];
/** Written as the server's own ids, which say nothing to a person. */
const OPAQUE = ['category_ids'];
/** Whose commission rule it is, shown even when only the rule changed. */
const NAMING = ['staff', 'target', 'item'];
const isRole = (key: string) => (ROLE_KEYS as readonly string[]).includes(key);
const words = (key: string) => key.replace(/[._]/g, ' ').replace(/^./, (first) => first.toUpperCase());

/** Log entries in the words of the screen. */
export function useDescribe() {
  const t = useTranslations('audit');
  const tr = useTranslations('roles');
  const tc = useTranslations('common');
  const tf = useTranslations('refunds');
  const { money, number } = useFormat();
  const methodName = useMethodName();
  // Names come from the log itself, so a newer one may have no text yet.
  const known = (key: string, otherwise: string) => (t.has(key as never) ? t(key as never) : words(otherwise));

  const role = (value: unknown) => (isRole(String(value)) ? tr(value as 'owner') : String(value));
  const label = (key: string) => (isRole(key) ? role(key) : known(`field.${key}`, key));

  /** `side` is the whole of before or after, for a value that depends on another. */
  function value(key: string, given: unknown, side: Values): string {
    if (key === 'staff' && given === '') return t('value.everyone');
    if (given === null || given === undefined || given === '' || (Array.isArray(given) && !given.length)) return t('value.empty');
    if (FLAGS.includes(key)) return [true, 'true', 1, '1'].includes(given as never) ? t('value.yes') : t('value.no');
    if (key === 'role') return role(given);
    if (isRole(key) || key === 'percent') return `${number(Number(given))}%`;
    if (key === 'price') return money(Number(given));
    if (key === 'value' && side.type === 'fixed') return money(Number(given));
    if (key === 'value' && side.type === 'percentage') return `${number(Number(given))}%`;
    if (key === 'commission') {
      const rule = given as { kind: string; value: number };
      return rule.kind === 'percent' ? `${number(rule.value)}%` : t('value.each', { amount: money(rule.value) });
    }
    if (key === 'shares') {
      return (given as { name: string; amount: number }[]).map((one) => `${one.name} ${money(one.amount)}`).join(', ');
    }
    if (key === 'method') return methodName(String(given));
    if (key === 'methods') return (given as string[]).map(methodName).join(', ');
    if (CHOICES.includes(key)) return known(`value.${given}`, String(given));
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
      if (had && has && NAMING.includes(key) && JSON.stringify(from) === JSON.stringify(to)) {
        return [{ key, label: label(key), after: value(key, to, after!) }];
      }
      // A name on one side only says whose record it was, which the row already shows.
      if (had && has ? JSON.stringify(from) === JSON.stringify(to) && !HIDDEN.includes(String(to)) : key === 'name') return [];
      if (HIDDEN.includes(String(from)) || HIDDEN.includes(String(to)) || OPAQUE.includes(key)) {
        return [{ key, label: label(key), after: t('value.changed') }];
      }
      if (had && has) return [{ key, label: label(key), before: value(key, from, before!), after: value(key, to, after!) }];
      const only = had ? from : to;
      if (only === null || only === undefined) return [];
      return [{ key, label: label(key), ...(had ? { before: value(key, only, before!) } : { after: value(key, only, after!) }) }];
    });
  }

  /** A preset refund reason is stored as its code; anything typed stays as typed. */
  function reason({ action, reason: given }: LogEntry): string | null {
    const preset = action === 'refund.created' && Object.entries(REASON_KEYS).find(([code]) => code === given);
    return preset ? tf(preset[1]) : given;
  }

  return { actionName: (action: string) => known(`did.${action}`, action), role, changes, reason };
}
