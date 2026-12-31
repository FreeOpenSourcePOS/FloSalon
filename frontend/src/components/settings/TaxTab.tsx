'use client';

import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { BadgeCheck, ChevronDown, Percent, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { getCountryByCode, getLocalizedCountryName } from '@/lib/countries';
import { LANGUAGES } from '@/lib/i18n/languages';
import type { TaxPack, TaxPackList } from '@/lib/types';
import { cn } from '@/lib/utils';
import { usePrefsStore } from '@/store/prefs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, Section } from '@/components/ui/card';
import { Check, Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { IconTile } from '@/components/ui/icon-tile';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { SwitchRow } from '@/components/ui/switch';

interface TaxSettings {
  tax_registered: boolean;
  gstin: string;
  state_code: string;
  tax_scheme: string;
  country: string;
}

export default function TaxTab() {
  const [settings, setSettings] = useState<TaxSettings | null>(null);
  const [packs, setPacks] = useState<TaxPackList | null>(null);
  const tc = useTranslations('common');
  const apiError = useApiError();

  const loadPacks = useCallback(async () => {
    const { data } = await api.get('/tax-packs');
    setPacks(data);
  }, []);

  useEffect(() => {
    Promise.all([api.get('/settings/tax').then((res) => setSettings(res.data)), loadPacks()])
      .catch((err) => toast.error(apiError(err, tc('loadFailed'))));
  }, [loadPacks, apiError, tc]);

  return (
    <div className="space-y-5">
      {!settings && !packs && <Skeleton className="h-96 rounded-2xl" />}
      {settings && (
        <Registration
          settings={settings}
          label={packs?.active?.registration_label}
          // Registration and scheme decide what the pack list has to warn about.
          onSaved={(next) => { setSettings(next); loadPacks().catch(() => {}); }}
        />
      )}
      {packs && <PackPicker packs={packs} registered={settings?.tax_registered ?? true} onChange={setPacks} reload={loadPacks} />}
      {packs && <ManualSetup packs={packs} onSaved={setPacks} />}
    </div>
  );
}

function Registration({ settings, label, onSaved }: { settings: TaxSettings; label?: string; onSaved: (next: TaxSettings) => void }) {
  const t = useTranslations('tax');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [form, setForm] = useState(settings);
  const idLabel = label || getCountryByCode(form.country)?.taxIdLabel || t('taxId');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const { tax_registered, gstin, state_code, tax_scheme } = form;
    try {
      const { data } = await api.put('/settings/tax', { tax_registered, gstin, state_code, tax_scheme });
      setForm(data);
      onSaved(data);
      toast.success(tc('saved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  return (
    <Section icon={BadgeCheck} color="emerald" title={t('registration')}>
      <form onSubmit={save} className="space-y-4 p-5">
        <SwitchRow id="tax_registered" label={t('registered')} checked={form.tax_registered} onChange={(tax_registered) => setForm({ ...form, tax_registered })} />
        <Field label={idLabel} htmlFor="tax_number">
          <Input id="tax_number" dir="ltr" value={form.gstin} onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })} />
        </Field>
        {form.country === 'IN' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label={tc('stateCode')} htmlFor="tax_state">
              <Input id="tax_state" dir="ltr" inputMode="numeric" maxLength={2} value={form.state_code} onChange={(e) => setForm({ ...form, state_code: e.target.value })} />
            </Field>
            {form.tax_registered && (
              <Field label={t('scheme')} htmlFor="tax_scheme">
                <Select id="tax_scheme" value={form.tax_scheme} onChange={(e) => setForm({ ...form, tax_scheme: e.target.value })}>
                  <option value="regular">{t('schemeRegular')}</option>
                  <option value="composition">{t('schemeComposition')}</option>
                </Select>
              </Field>
            )}
          </div>
        )}
        <Button type="submit">{tc('save')}</Button>
      </form>
    </Section>
  );
}

function PackPicker({ packs, registered, onChange, reload }: {
  packs: TaxPackList; registered: boolean; onChange: (next: TaxPackList) => void; reload: () => Promise<void>;
}) {
  const t = useTranslations('tax');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const locale = LANGUAGES[usePrefsStore((state) => state.language)].locale;
  const [busy, setBusy] = useState(false);
  const country = getLocalizedCountryName(packs.country, locale);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  const activate = (pack: TaxPack, acknowledged: boolean) => run(async () => {
    const send = (acknowledge_disclaimer: boolean) =>
      api.post('/tax-packs/activate', { id: pack.id, version: pack.version, acknowledge_disclaimer });
    try {
      await send(acknowledged);
    } catch (err) {
      if (!axios.isAxiosError(err) || err.response?.data?.code !== 'acknowledgement_required') throw err;
      if (!confirm(`${t('disclaimer')}\n\n${t('acknowledge')}`)) return;
      await send(true);
    }
    await reload();
    toast.success(t('activated'));
  });

  const turnOff = () => run(async () => {
    if (!confirm(t('turnOffConfirm'))) return;
    const { data } = await api.post('/tax-packs/deactivate');
    onChange(data);
    toast.success(t('turnedOff'));
  });

  const checkUpdates = () => run(async () => {
    const { data } = await api.post('/tax-packs/check-updates');
    if (data.status === 'offline') toast(t('updatesOffline'));
    else if (data.status === 'unavailable') toast(t('updatesUnavailable'));
    else {
      await reload();
      toast.success(data.installed.length ? t('updatesFound') : t('updatesNone'));
    }
  });

  return (
    <Section
      icon={Percent}
      color="amber"
      title={t('packsTitle', { country })}
      action={<Button variant="outline" size="sm" onClick={checkUpdates} disabled={busy}>{t('checkUpdates')}</Button>}
    >
      <div className="space-y-4 p-5">
        <p className="text-sm text-muted-foreground">{t('accountantHint')}</p>
        {packs.needs_pack && <Notice role="status"><p className="min-w-0 flex-1">{t('needsPack')}</p></Notice>}
        {packs.composition && <Notice role="status"><p className="min-w-0 flex-1">{t('compositionHint')}</p></Notice>}
        {!packs.active && !packs.needs_pack && <p className="text-sm text-muted-foreground">{t('noneActive')}</p>}
        {packs.active && !registered && <Notice role="status"><p className="min-w-0 flex-1">{t('notRegisteredHint')}</p></Notice>}
        {packs.available.length === 0 && <p className="text-sm text-muted-foreground">{t('noneAvailable', { country })}</p>}
        {packs.available.map((pack) => (
          <PackCard key={`${pack.id}@${pack.version}`} pack={pack} busy={busy} onActivate={activate} onTurnOff={turnOff} />
        ))}
      </div>
    </Section>
  );
}

function PackCard({ pack, busy, onActivate, onTurnOff }: {
  pack: TaxPack; busy: boolean; onActivate: (pack: TaxPack, acknowledged: boolean) => void; onTurnOff: () => void;
}) {
  const t = useTranslations('tax');
  const { date, number } = useFormat();
  const [acknowledged, setAcknowledged] = useState(false);
  const manual = pack.origin === 'local';
  const community = pack.source_type === 'community' && !manual;

  return (
    <div className={cn('space-y-3 rounded-xl border p-4 text-sm', pack.is_active ? 'border-ring' : 'border-border')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{manual ? t('manualTitle') : pack.publisher}</span>
        <bdi className="text-xs text-muted-foreground">v{pack.version}</bdi>
        {pack.is_active && <Badge tone="success">{t('active')}</Badge>}
        {!manual && <Badge tone={community ? 'warning' : 'accent'}>{community ? t('community') : t('official')}</Badge>}
        {pack.expired && <Badge tone="danger">{t('expired')}</Badge>}
      </div>
      {pack.expired && <Notice><p className="min-w-0 flex-1">{t('expiredHint')}</p></Notice>}
      <ul className="divide-y divide-border rounded-xl bg-secondary px-3.5">
        {pack.categories.map((category) => (
          <li key={category.id} className="flex items-center justify-between gap-3 py-2">
            <span>
              {category.label}
              {category.kind_default?.map((kind) => <Badge key={kind} tone="accent" className="ms-2">{kind === 'service' ? t('defaultServices') : t('defaultProducts')}</Badge>)}
            </span>
            <span className="font-semibold tabular-nums">{number(category.rate)}%</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{pack.inclusive_default ? t('inclusive') : t('exclusive')}</p>
      {!manual && pack.effective_from && (
        <p className="text-xs text-muted-foreground">
          {pack.effective_to
            ? t('effectiveRange', { from: date(pack.effective_from), to: date(pack.effective_to) })
            : t('effectiveFrom', { date: date(pack.effective_from) })}
        </p>
      )}
      {pack.notes && <p className="text-xs text-muted-foreground" dir="auto">{pack.notes}</p>}
      {pack.reviewed_at && <p className="text-xs text-muted-foreground">{t('reviewed', { date: date(pack.reviewed_at) })}</p>}
      {!!pack.sources?.length && (
        <div className="text-xs">
          <span className="text-muted-foreground">{t('sources')}</span>
          <ul className="list-disc ps-5">
            {pack.sources.map((source) => (
              <li key={source} className="break-all" dir="auto">
                {/^https:\/\//.test(source) ? <a href={source} target="_blank" rel="noopener noreferrer" className="underline">{source}</a> : source}
              </li>
            ))}
          </ul>
        </div>
      )}
      {community && !pack.is_active && (
        <div className="space-y-2.5 rounded-xl bg-secondary p-3.5">
          <p>{t('disclaimer')}</p>
          <Check id={`ack_${pack.id}_${pack.version}`} label={t('acknowledge')} checked={acknowledged} onChange={setAcknowledged} />
        </div>
      )}
      {pack.is_active
        ? <Button variant="outline" size="sm" disabled={busy} onClick={onTurnOff}>{t('turnOff')}</Button>
        : <Button size="sm" disabled={busy || (community && !acknowledged)} onClick={() => onActivate(pack, acknowledged)}>{t('use')}</Button>}
    </div>
  );
}

const newCategory = () => ({ label: '', components: [{ label: '', rate: '' }] });

function ManualSetup({ packs, onSaved }: { packs: TaxPackList; onSaved: (next: TaxPackList) => void }) {
  const t = useTranslations('tax');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [inclusive, setInclusive] = useState(false);
  const [label, setLabel] = useState('');
  const [categories, setCategories] = useState([newCategory()]);
  const [serviceDefault, setServiceDefault] = useState(0);
  const [productDefault, setProductDefault] = useState(0);
  const [busy, setBusy] = useState(false);

  type Category = ReturnType<typeof newCategory>;
  const update = (index: number, change: (category: Category) => Category) =>
    setCategories((current) => current.map((category, i) => (i === index ? change(category) : category)));

  function removeCategory(index: number) {
    setCategories((current) => current.filter((_, i) => i !== index));
    const shift = (chosen: number) => (chosen > index ? chosen - 1 : chosen === index ? 0 : chosen);
    setServiceDefault(shift);
    setProductDefault(shift);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (packs.active && !confirm(t('manualReplace'))) return;
    setBusy(true);
    try {
      const { data } = await api.put('/tax-packs/manual', {
        registration_label: label.trim() || undefined,
        inclusive,
        categories: categories.map((category) => ({
          label: category.label.trim(),
          components: category.components.map((component) => ({ label: component.label.trim() || category.label.trim(), rate: Number(component.rate) })),
        })),
        default_service_index: serviceDefault,
        default_product_index: productDefault,
      });
      onSaved(data);
      toast.success(t('manualSaved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  const defaultSelect = (id: string, text: string, value: number, onChange: (next: number) => void) => (
    <Field label={text} htmlFor={id}>
      <Select id={id} value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {categories.map((category, index) => <option key={index} value={index}>{category.label || `${t('categoryName')} ${index + 1}`}</option>)}
      </Select>
    </Field>
  );

  return (
    <Card className="overflow-hidden">
      <details className="group">
        <summary className="flex list-none items-center gap-3 px-5 py-3.5 font-semibold outline-none transition-colors hover:bg-secondary/60 focus-visible:bg-secondary [&::-webkit-details-marker]:hidden">
          <IconTile icon={SlidersHorizontal} color="blue" size="sm" />
          <span className="flex-1">{t('manualTitle')}</span>
          <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <form onSubmit={save} className="space-y-4 border-t border-border p-5">
          <p className="text-sm text-muted-foreground">{t('manualHint')}</p>
          {packs.country === 'IN' && <p className="text-sm text-muted-foreground">{t('servicesFixed')}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('prices')} htmlFor="manual_inclusive">
              <Select id="manual_inclusive" value={String(inclusive)} onChange={(e) => setInclusive(e.target.value === 'true')}>
                <option value="false">{t('exclusive')}</option>
                <option value="true">{t('inclusive')}</option>
              </Select>
            </Field>
            <Field label={t('registrationLabel')} htmlFor="manual_label">
              <Input id="manual_label" maxLength={60} placeholder="VAT No." value={label} onChange={(e) => setLabel(e.target.value)} />
            </Field>
          </div>
          {categories.map((category, index) => (
            <fieldset key={index} className="space-y-3 rounded-xl border border-border p-4">
              <div className="flex items-end gap-2">
                <Field label={t('categoryName')} htmlFor={`manual_category_${index}`} className="flex-1">
                  <Input id={`manual_category_${index}`} value={category.label} onChange={(e) => update(index, (c) => ({ ...c, label: e.target.value }))} required />
                </Field>
                {categories.length > 1 && (
                  <IconButton icon={Trash2} label={tc('remove')} size="icon" destructive onClick={() => removeCategory(index)} />
                )}
              </div>
              {category.components.map((component, position) => (
                <div key={position} className="flex items-end gap-2">
                  <Field label={t('taxName')} htmlFor={`manual_name_${index}_${position}`} className="flex-1">
                    <Input id={`manual_name_${index}_${position}`} value={component.label} onChange={(e) => update(index, (c) => ({ ...c, components: c.components.map((item, i) => (i === position ? { ...item, label: e.target.value } : item)) }))} />
                  </Field>
                  <Field label={t('rate')} htmlFor={`manual_rate_${index}_${position}`} className="w-28">
                    <Input id={`manual_rate_${index}_${position}`} type="number" min={0} max={100} step="any" value={component.rate} onChange={(e) => update(index, (c) => ({ ...c, components: c.components.map((item, i) => (i === position ? { ...item, rate: e.target.value } : item)) }))} required />
                  </Field>
                  {category.components.length > 1 && (
                    <IconButton icon={Trash2} label={tc('remove')} size="icon" destructive onClick={() => update(index, (c) => ({ ...c, components: c.components.filter((_, i) => i !== position) }))} />
                  )}
                </div>
              ))}
              <Button type="button" variant="ghost" size="sm" onClick={() => update(index, (c) => ({ ...c, components: [...c.components, { label: '', rate: '' }] }))}>
                <Plus className="h-4 w-4" /> {t('addTax')}
              </Button>
            </fieldset>
          ))}
          <Button type="button" variant="outline" size="sm" onClick={() => setCategories((current) => [...current, newCategory()])}>
            <Plus className="h-4 w-4" /> {t('addCategory')}
          </Button>
          <div className="grid gap-3 sm:grid-cols-2">
            {defaultSelect('manual_service', t('defaultServices'), serviceDefault, setServiceDefault)}
            {defaultSelect('manual_product', t('defaultProducts'), productDefault, setProductDefault)}
          </div>
          <Button type="submit" disabled={busy}>{t('manualSave')}</Button>
        </form>
      </details>
    </Card>
  );
}
