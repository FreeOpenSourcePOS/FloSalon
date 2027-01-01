'use client';

/** Which service categories need a patch test before they are done. */
import { FlaskConical } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { DEFAULT_PATCH_TEST_VALID_DAYS, DEFAULT_PATCH_TEST_WAIT_HOURS, type CategoryPatchTest } from '@shared/client-types';
import { Button } from '@/components/ui/button';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import type { Category } from '@/lib/types';

type Rule = Category & CategoryPatchTest;

export function PatchTestRules() {
  const t = useTranslations('clients');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><FlaskConical aria-hidden="true" className="size-4" /> {t('patchTests')}</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('patchTests')}>
        <Rules />
      </Modal>
    </>
  );
}

function Rules() {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const ts = useTranslations('schedule');
  const apiError = useApiError();
  const [categories, setCategories] = useState<Rule[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setCategories((await api.get('/categories')).data.categories);
    } catch (err) {
      setFailed(true);
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc]);

  useEffect(() => { void load(); }, [load]);

  if (failed) return <Button variant="outline" onClick={() => void load()}>{ts('retry')}</Button>;
  if (!categories) return <Skeleton className="h-32 rounded-xl" />;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">{t('rulesHint')}</p>
      {!categories.length && <p className="text-sm">{t('noCategories')}</p>}
      {categories.map((category) => <RuleForm key={category.id} category={category} />)}
    </div>
  );
}

function RuleForm({ category }: { category: Rule }) {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [needed, setNeeded] = useState(!!category.patch_test_valid_days);
  const [days, setDays] = useState(String(category.patch_test_valid_days ?? DEFAULT_PATCH_TEST_VALID_DAYS));
  const [hours, setHours] = useState(String(category.patch_test_wait_hours ?? DEFAULT_PATCH_TEST_WAIT_HOURS));
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.put(`/categories/${category.id}`, needed
        ? { patch_test_valid_days: Number(days), patch_test_wait_hours: Number(hours) }
        : { patch_test_valid_days: null, patch_test_wait_hours: null });
      toast.success(tc('saved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    setBusy(false);
  }

  return (
    <form onSubmit={save} className="space-y-3 rounded-xl border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{category.name}</h3>
        <Check id={`patch_needed_${category.id}`} label={t('needsTest')} checked={needed} onChange={setNeeded} />
      </div>
      {needed && (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('validDays')} htmlFor={`patch_days_${category.id}`}>
            <Input id={`patch_days_${category.id}`} type="number" min={1} max={3650} step={1} required value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
          <Field label={t('waitHours')} htmlFor={`patch_hours_${category.id}`}>
            <Input id={`patch_hours_${category.id}`} type="number" min={0} max={720} step={1} required value={hours} onChange={(e) => setHours(e.target.value)} />
          </Field>
        </div>
      )}
      <Button type="submit" size="sm" variant="outline" disabled={busy} aria-label={`${tc('save')}: ${category.name}`}>{tc('save')}</Button>
    </form>
  );
}
