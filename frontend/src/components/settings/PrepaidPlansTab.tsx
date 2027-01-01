'use client';

import { Layers, Percent, Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import {
  COMMISSION_PREPAID, PLAN_KINDS, PREPAID_KINDS, TAX_WHEN_CHOICES, VALID_UNITS,
  type PlanKind, type PlanRequest, type PrepaidPlan, type PrepaidSettings, type PrepaidSettingsAnswer, type ValidUnit,
} from '@shared/prepaid-types';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Product } from '@/lib/types';
import { useCan } from '@/store/auth';
import { useSellError } from '@/components/tickets/useSellError';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { SwitchRow } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';

export default function PrepaidPlansTab() {
  const canSeeRules = useCan('prepaid.view');
  return (
    <div className="space-y-5">
      <Plans />
      {canSeeRules && <Rules />}
    </div>
  );
}

function Failed({ onRetry }: { onRetry: () => void }) {
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  return (
    <p role="alert" className="flex items-center justify-between gap-3 p-5 text-sm text-destructive">
      {tc('loadFailed')}
      <Button variant="outline" size="sm" onClick={onRetry}>{tp('retry')}</Button>
    </p>
  );
}

function Plans() {
  const t = useTranslations('sell');
  const tc = useTranslations('common');
  const { money, number } = useFormat();
  const [data, setData] = useState<{ plans: PrepaidPlan[]; services: Product[] } | null>(null);
  const [failed, setFailed] = useState(false);
  /** The plan being edited, or 'new'. */
  const [editing, setEditing] = useState<PrepaidPlan | 'new' | null>(null);

  const load = useCallback(async () => {
    try {
      const [plans, products] = await Promise.all([api.get('/prepaid/plans'), api.get('/products', { params: { active: 'true' } })]);
      setData({ plans: plans.data.plans, services: products.data.products.filter((product: Product) => product.kind === 'service') });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const validity = (plan: PrepaidPlan) => (plan.valid_count === null
    ? t('plans.noEnd')
    : t(plan.valid_unit === 'day' ? 'plans.days' : 'plans.months', { count: number(plan.valid_count) }));

  return (
    <Section icon={Layers} color="emerald" title={t('plans.title')}
      action={data && <Button size="sm" onClick={() => setEditing('new')}><Plus aria-hidden="true" className="size-4" /> {t('plans.new')}</Button>}>
      {failed ? <Failed onRetry={() => void load()} /> : !data ? <Skeleton className="m-5 h-24 rounded-xl" />
        : !data.plans.length ? <EmptyState icon={Layers} text={t('noPlans')} />
          : (
            <ul className="divide-y divide-border text-sm">
              {data.plans.map((plan) => (
                <li key={plan.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1 basis-40">
                    <div className="truncate font-medium">{plan.name}</div>
                    <div className="text-xs text-muted-foreground">{t(plan.kind)} · {validity(plan)}</div>
                  </div>
                  {!plan.is_active && <Badge tone="warning">{t('plans.offSale')}</Badge>}
                  <span className="font-semibold tabular-nums">{money(plan.price)}</span>
                  <Button variant="ghost" size="sm" aria-label={`${tc('edit')}: ${plan.name}`} onClick={() => setEditing(plan)}>{tc('edit')}</Button>
                </li>
              ))}
            </ul>
          )}
      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? t('plans.new') : editing?.name ?? ''}>
        {editing && data && (
          <PlanForm plan={editing === 'new' ? null : editing} services={data.services}
            onSaved={() => { setEditing(null); void load(); }} />
        )}
      </Modal>
    </Section>
  );
}

interface Group { key: number; ids: string[]; sessions: string }
let groupKey = 0;

function PlanForm({ plan, services, onSaved }: { plan: PrepaidPlan | null; services: Product[]; onSaved: () => void }) {
  const t = useTranslations('sell.plans');
  const ts = useTranslations('sell');
  const tc = useTranslations('common');
  const sellError = useSellError();
  const { money, moneyStep } = useFormat();
  const [kind, setKind] = useState<PlanKind>(plan?.kind ?? 'package');
  const [name, setName] = useState(plan?.name ?? '');
  const [price, setPrice] = useState(plan ? String(plan.price) : '');
  const [count, setCount] = useState(plan?.valid_count ? String(plan.valid_count) : '');
  const [unit, setUnit] = useState<ValidUnit | ''>(plan ? plan.valid_unit ?? '' : 'month');
  const [groups, setGroups] = useState<Group[]>(() => (plan?.groups ?? [{ service_ids: [], sessions: 0 }]).map((group) => ({
    key: ++groupKey,
    // A service taken off the list cannot be saved again.
    ids: group.service_ids.filter((id) => services.some((service) => service.id === id)),
    sessions: group.sessions ? String(group.sessions) : '',
  })));
  const [servicesPercent, setServicesPercent] = useState(plan?.services_percent ? String(plan.services_percent) : '');
  const [productsPercent, setProductsPercent] = useState(plan?.products_percent ? String(plan.products_percent) : '');
  const [active, setActive] = useState(plan?.is_active ?? true);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);

  const member = kind === 'membership';
  const nothing = !groups.length && !(member && (Number(servicesPercent) > 0 || Number(productsPercent) > 0));

  // The price is shared over the sessions by what each would cost on its own.
  const usual = (group: Group) => {
    const chosen = services.filter((service) => group.ids.includes(service.id));
    return chosen.length ? chosen.reduce((sum, service) => sum + Number(service.price), 0) / chosen.length : 0;
  };
  const list = groups.reduce((sum, group) => sum + usual(group) * (Number(group.sessions) || 0), 0);
  // A membership's sessions are never worth more than their own price.
  const shared = member ? Math.min(Number(price) || 0, list) : Number(price) || 0;
  const rest = member && list > 0 ? (Number(price) || 0) - shared : 0;

  const change = (key: number, values: Partial<Group>) => setGroups((all) => all.map((group) => (group.key === key ? { ...group, ...values } : group)));

  async function save(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    if (nothing || groups.some((group) => !group.ids.length)) return;
    const body: PlanRequest = {
      kind, name: name.trim(), price: Number(price),
      valid_count: unit ? Number(count) : null, valid_unit: unit || null,
      groups: groups.map((group) => ({ service_ids: group.ids, sessions: Number(group.sessions) })),
      ...(member ? { services_percent: Number(servicesPercent) || 0, products_percent: Number(productsPercent) || 0 } : {}),
      is_active: active,
    };
    setBusy(true);
    try {
      if (plan) await api.put(`/prepaid/plans/${plan.id}`, body);
      else await api.post('/prepaid/plans', body);
      toast.success(tc('saved'));
      onSaved();
    } catch (err) {
      toast.error(sellError(err, tc('saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  const percentField = (id: string, label: string, value: string, set: (value: string) => void) => (
    <Field label={label} htmlFor={id}>
      <Input id={id} type="number" inputMode="decimal" min={0} max={100} step="any" value={value} onChange={(e) => set(e.target.value)} />
    </Field>
  );

  return (
    <form onSubmit={save} className="space-y-4">
      {!plan && (
        <Segmented label={t('title')} value={kind} onChange={setKind}
          options={PLAN_KINDS.map((value) => ({ value, label: ts(value) }))} />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('name')} htmlFor="plan_name" className="sm:col-span-2">
          <Input id="plan_name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={member ? t('fee') : t('price')} htmlFor="plan_price" hint={plan ? t('newSalesOnly') : undefined}>
          <Input id="plan_price" type="number" inputMode="decimal" required min={0} step={moneyStep} value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
        <Field label={member ? t('period') : t('validFor')} htmlFor="plan_valid">
          <div className="flex gap-2">
            {unit && (
              <Input id="plan_valid" type="number" inputMode="numeric" required min={1} max={3650} step={1} className="w-24"
                value={count} onChange={(e) => setCount(e.target.value)} />
            )}
            <Select id={unit ? 'plan_unit' : 'plan_valid'} aria-label={member ? t('period') : t('validFor')} value={unit} onChange={(e) => setUnit(e.target.value as ValidUnit | '')}>
              {VALID_UNITS.map((value) => <option key={value} value={value}>{t(value === 'day' ? 'unitDays' : 'unitMonths')}</option>)}
              <option value="">{t('noEnd')}</option>
            </Select>
          </div>
        </Field>
      </div>

      {groups.map((group, index) => (
        <fieldset key={group.key} className="space-y-3 rounded-xl border border-border p-3">
          <legend className="px-1 text-sm font-medium">{t('group', { number: index + 1 })}</legend>
          <ServiceChoice id={`plan_group_${group.key}`} services={services} chosen={group.ids} onChange={(ids) => change(group.key, { ids })} />
          {!group.ids.length && (tried || group.sessions !== '') && <p role="alert" className="text-xs font-medium text-destructive">{t('chooseService')}</p>}
          <div className="flex items-start gap-3">
            <Field label={t('sessions')} htmlFor={`plan_sessions_${group.key}`} className="w-36"
              hint={shared > 0 && list > 0 && usual(group) > 0 ? t('worth', { amount: money(shared * usual(group) / list) }) : undefined}>
              <Input id={`plan_sessions_${group.key}`} type="number" inputMode="numeric" required min={1} max={1000} step={1}
                value={group.sessions} onChange={(e) => change(group.key, { sessions: e.target.value })} />
            </Field>
            <Button type="button" variant="ghost" size="sm" className="ms-auto mt-6" onClick={() => setGroups((all) => all.filter((other) => other !== group))}>
              <Trash2 aria-hidden="true" className="size-4" /> {tc('remove')}
            </Button>
          </div>
        </fieldset>
      ))}
      {groups.length < 20 && (
        <Button type="button" variant="outline" size="sm" onClick={() => setGroups((all) => [...all, { key: ++groupKey, ids: [], sessions: '' }])}>
          <Plus aria-hidden="true" className="size-4" /> {t('addGroup')}
        </Button>
      )}
      {rest > 0 && <p className="rounded-xl bg-accent px-3 py-2 text-sm tabular-nums text-accent-foreground">{t('rest', { amount: money(rest) })}</p>}

      {member && (
        <div className="grid gap-4 sm:grid-cols-2">
          {percentField('plan_services_percent', t('servicesPercent'), servicesPercent, setServicesPercent)}
          {percentField('plan_products_percent', t('productsPercent'), productsPercent, setProductsPercent)}
        </div>
      )}
      <SwitchRow id="plan_active" label={t('onSale')} checked={active} onChange={setActive} />
      {nothing && <p role="alert" className="text-sm font-medium text-destructive">{member ? t('needBenefit') : t('needSessions')}</p>}
      <Button type="submit" className="w-full" disabled={busy || nothing}>{tc('save')}</Button>
    </form>
  );
}

function ServiceChoice({ id, services, chosen, onChange }: { id: string; services: Product[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  const t = useTranslations('sell.plans');
  const tc = useTranslations('common');
  const [search, setSearch] = useState('');
  const shown = services.filter((service) => service.name.toLowerCase().includes(search.toLowerCase()));
  return (
    <div className="space-y-2">
      <Input aria-label={t('findService')} placeholder={t('findService')} value={search} onChange={(e) => setSearch(e.target.value)}
        // Enter would save the plan.
        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />
      <div className="max-h-40 space-y-1.5 overflow-y-auto p-0.5">
        {shown.map((service) => (
          <Check key={service.id} id={`${id}_${service.id}`} label={service.name} checked={chosen.includes(service.id)}
            onChange={(on) => onChange(on ? [...chosen, service.id] : chosen.filter((other) => other !== service.id))} />
        ))}
        {!shown.length && <p className="text-sm text-muted-foreground">{tc('noResults')}</p>}
      </div>
    </div>
  );
}

const WHEN_LABELS = { pack: 'byDefault', sale: 'whenSold', use: 'whenUsed' } as const;
const KIND_LABELS = { package: 'taxPackage', membership: 'taxMembership', voucher: 'taxVoucher' } as const;
const COMMISSION_LABELS = { paid_value: 'paidValue', list_price: 'listPrice' } as const;

function Rules() {
  const t = useTranslations('sell.rules');
  const tc = useTranslations('common');
  const sellError = useSellError();
  const canEdit = useCan('prepaid.settings');
  const [data, setData] = useState<PrepaidSettingsAnswer | null>(null);
  const [form, setForm] = useState<(Omit<PrepaidSettings, 'voucher_valid_months' | 'renewal_reminder_days'> & { months: string; days: string }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const show = useCallback((answer: PrepaidSettingsAnswer) => {
    const { voucher_valid_months: months, renewal_reminder_days: days, ...rest } = answer.settings;
    setData(answer);
    setForm({ ...rest, months: months === null ? '' : String(months), days: String(days) });
  }, []);
  const load = useCallback(async () => {
    try {
      show((await api.get<PrepaidSettingsAnswer>('/prepaid/settings')).data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [show]);
  useEffect(() => { void load(); }, [load]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    const { months, days, ...rest } = form;
    setBusy(true);
    try {
      const body: PrepaidSettings = { ...rest, voucher_valid_months: months === '' ? null : Number(months), renewal_reminder_days: Number(days) };
      show((await api.put<PrepaidSettingsAnswer>('/prepaid/settings', body)).data);
      toast.success(tc('saved'));
    } catch (err) {
      toast.error(sellError(err, tc('saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section icon={Percent} color="violet" title={t('title')}>
      {failed ? <Failed onRetry={() => void load()} /> : !data || !form ? <Skeleton className="m-5 h-48 rounded-xl" /> : (
        <form onSubmit={save} className="space-y-5 p-5">
          {!canEdit && <p className="text-sm text-muted-foreground">{t('ownerOnly')}</p>}
          <Notice role="status">
            <p className="min-w-0 flex-1">{!data.pack_checked && <strong className="block">{t('notChecked')}</strong>}{t('askAccountant')}</p>
          </Notice>
          <fieldset disabled={!canEdit} className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-3">
              {PREPAID_KINDS.map((kind) => (
                <Field key={kind} label={t(KIND_LABELS[kind])} htmlFor={`tax_when_${kind}`}
                  hint={t(data.tax[kind].timing === 'sale' ? 'nowSold' : 'nowUsed')}>
                  <Select id={`tax_when_${kind}`} className="w-full" value={form[`tax_when_${kind}`]}
                    onChange={(e) => setForm({ ...form, [`tax_when_${kind}`]: e.target.value })}>
                    {TAX_WHEN_CHOICES.map((choice) => <option key={choice} value={choice}>{t(WHEN_LABELS[choice])}</option>)}
                  </Select>
                </Field>
              ))}
            </div>
            <Field label={t('commission')}>
              <Segmented label={t('commission')} value={form.commission_prepaid} onChange={(commission_prepaid) => setForm({ ...form, commission_prepaid })}
                options={COMMISSION_PREPAID.map((value) => ({ value, label: t(COMMISSION_LABELS[value]) }))} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('voucherMonths')} htmlFor="voucher_valid_months" hint={t('voucherMonthsHint')}>
                <Input id="voucher_valid_months" type="number" inputMode="numeric" min={1} max={120} step={1}
                  value={form.months} onChange={(e) => setForm({ ...form, months: e.target.value })} />
              </Field>
              <Field label={t('reminderDays')} htmlFor="renewal_reminder_days">
                <Input id="renewal_reminder_days" type="number" inputMode="numeric" required min={0} max={365} step={1}
                  value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })} />
              </Field>
            </div>
            <Field label={t('voucherTerms')} htmlFor="voucher_terms">
              <Textarea id="voucher_terms" maxLength={300} placeholder={t('termsExample')} value={form.voucher_terms}
                onChange={(e) => setForm({ ...form, voucher_terms: e.target.value })} />
            </Field>
            {canEdit && <Button type="submit" disabled={busy}>{tc('save')}</Button>}
          </fieldset>
        </form>
      )}
    </Section>
  );
}
