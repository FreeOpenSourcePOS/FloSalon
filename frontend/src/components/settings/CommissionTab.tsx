'use client';

import { COMMISSION_BASES, COMMISSION_TARGETS, type CommissionKind, type CommissionRule, type CommissionTarget } from '@shared/money-types';
import type { PayRules } from '@shared/pay';
import { HandCoins } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

const BASE_LABELS = { after_discount: 'afterDiscount', before_discount: 'beforeDiscount' } as const;
const TARGET_LABELS = { item: 'targetItem', category: 'targetCategory', services: 'targetServices', products: 'targetProducts' } as const;

export default function CommissionTab() {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const ts = useTranslations('settings');
  const tp = useTranslations('payments');
  const apiError = useApiError();
  const { money, number } = useFormat();
  const [data, setData] = useState<PayRules | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data: rules } = await api.get<PayRules>('/pay/rules');
      setData(rules);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function change(body: object) {
    setBusy(true);
    try {
      const { data: rules } = await api.put<PayRules>('/pay/rules', body);
      setData(rules);
      toast.success(tc('saved'));
      return true;
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (failed) return <Button variant="outline" onClick={() => void load()}>{tp('retry')}</Button>;
  if (!data) return <Skeleton className="h-56 rounded-2xl" />;

  const who = (rule: CommissionRule) => (rule.staff_id ? data.people.find((person) => person.id === rule.staff_id)?.name ?? '—' : t('everyone'));
  const what = (rule: CommissionRule) => {
    if (rule.target === 'services' || rule.target === 'products') return t(TARGET_LABELS[rule.target]);
    const list = rule.target === 'item' ? data.products : data.categories;
    return list.find((entry) => entry.id === rule.target_id)?.name ?? '—';
  };
  const value = (rule: CommissionRule) => (rule.kind === 'percent' ? `${number(rule.value)}%` : t('each', { amount: money(rule.value) }));

  return (
    <Section icon={HandCoins} color="emerald" title={ts('tabs.commission')}>
      <div className="space-y-5 p-5">
        <p className="text-sm text-muted-foreground">{t('rulesIntro')}</p>
        <Field label={t('baseLabel')} hint={t('baseHint')}>
          <Segmented label={t('baseLabel')} value={data.base} onChange={(base) => void change({ base })}
            options={COMMISSION_BASES.map((base) => ({ value: base, label: t(BASE_LABELS[base]) }))} />
        </Field>
        {data.rules.length === 0 ? <p className="text-sm text-muted-foreground">{t('noRules')}</p> : (
          <ul className="divide-y divide-border rounded-xl border border-border text-sm">
            {data.rules.map((rule) => (
              <li key={rule.id} className="flex flex-wrap items-center gap-3 px-4 py-2">
                <span className="min-w-0 flex-1 basis-32 truncate font-medium">{who(rule)}</span>
                <span className="min-w-0 flex-1 basis-32 truncate">{what(rule)}</span>
                <span className="w-20 text-end tabular-nums"><bdi>{value(rule)}</bdi></span>
                <Button variant="ghost" size="sm" disabled={busy} aria-label={`${tc('remove')}: ${who(rule)}, ${what(rule)}`}
                  onClick={() => void change({ remove: rule.id })}>{tc('remove')}</Button>
              </li>
            ))}
          </ul>
        )}
        <RuleForm data={data} busy={busy} onSave={(rule) => change({ rule })} />
      </div>
    </Section>
  );
}

function RuleForm({ data, busy, onSave }: { data: PayRules; busy: boolean; onSave: (rule: object) => Promise<boolean> }) {
  const t = useTranslations('pay');
  const { moneyStep } = useFormat();
  const [staffId, setStaffId] = useState('');
  const [target, setTarget] = useState<CommissionTarget>('services');
  const [targetId, setTargetId] = useState('');
  const [kind, setKind] = useState<CommissionKind>('percent');
  const [value, setValue] = useState('');
  const choices = target === 'item' ? data.products : target === 'category' ? data.categories : null;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (await onSave({ staff_id: staffId || null, target, target_id: choices ? targetId : null, kind, value })) setValue('');
  }

  return (
    <form onSubmit={save} className="space-y-4 border-t border-border pt-5">
      <h3 className="text-sm font-semibold">{t('newRule')}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('who')} htmlFor="rule_who">
          <Select id="rule_who" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">{t('everyone')}</option>
            {data.people.filter((person) => person.is_active).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </Select>
        </Field>
        <Field label={t('what')} htmlFor="rule_target">
          <Select id="rule_target" value={target} onChange={(e) => { setTarget(e.target.value as CommissionTarget); setTargetId(''); }}>
            {COMMISSION_TARGETS.map((option) => <option key={option} value={option}>{t(TARGET_LABELS[option])}</option>)}
          </Select>
        </Field>
        {choices && (
          <Field label={t(TARGET_LABELS[target])} htmlFor="rule_target_id" className="sm:col-span-2">
            <Select id="rule_target_id" required value={targetId} onChange={(e) => setTargetId(e.target.value)}>
              <option value="">—</option>
              {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label={t('kind')}>
          <Segmented label={t('kind')} value={kind} onChange={setKind}
            options={[{ value: 'percent', label: t('percent') }, { value: 'fixed', label: t('fixedAmount') }]} />
        </Field>
        <Field label={kind === 'percent' ? t('percent') : t('amount')} htmlFor="rule_value">
          <Input id="rule_value" type="number" inputMode="decimal" min={0} max={kind === 'percent' ? 100 : undefined}
            step={kind === 'percent' ? 'any' : moneyStep} required value={value} onChange={(e) => setValue(e.target.value)} />
        </Field>
      </div>
      <Button type="submit" disabled={busy}>{t('saveRule')}</Button>
    </form>
  );
}
