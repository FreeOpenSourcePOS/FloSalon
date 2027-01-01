'use client';

import { BadgePercent } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';

/** The roles that work on tickets; the owner has no limit. */
const ROLES = ['manager', 'cashier', 'stylist'] as const;
type Limits = Record<(typeof ROLES)[number], number | string>;

export default function DiscountsTab() {
  const t = useTranslations('discounts');
  const tr = useTranslations('roles');
  const tc = useTranslations('common');
  const ts = useTranslations('settings');
  const apiError = useApiError();
  const isOwner = useAuthStore((state) => state.user?.role) === 'owner';
  const [form, setForm] = useState<Limits | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    api.get('/discounts/limits').then(({ data }) => setForm(data.limits)).catch((err) => {
      setFailed(true);
      toast.error(apiError(err, tc('loadFailed')));
    });
  }, [apiError, tc]);

  useEffect(load, [load]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    try {
      const { data } = await api.put('/discounts/limits', { limits: Object.fromEntries(ROLES.map((role) => [role, Number(form[role])])) });
      setForm(data.limits);
      toast.success(tc('saved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    } finally {
      setSaving(false);
    }
  }

  if (failed) return <Button variant="outline" onClick={load}>{t('retry')}</Button>;
  if (!form) return <Skeleton className="h-56 rounded-2xl" />;

  return (
    <Section icon={BadgePercent} color="violet" title={ts('tabs.discounts')}>
      <form onSubmit={save} className="space-y-5 p-5">
        <p className="text-sm text-muted-foreground">{t('intro')}</p>
        <div className="grid gap-4 sm:grid-cols-3">
          {ROLES.map((role) => (
            <Field key={role} label={`${tr(role)} (%)`} htmlFor={`limit_${role}`}
              hint={role === 'manager' && !isOwner ? t('ownerOnly') : undefined}>
              <Input id={`limit_${role}`} type="number" min={0} max={100} step="any" value={form[role]}
                disabled={role === 'manager' && !isOwner} onChange={(e) => setForm({ ...form, [role]: e.target.value })} required />
            </Field>
          ))}
        </div>
        <Button type="submit" disabled={saving}>{tc('save')}</Button>
      </form>
    </Section>
  );
}
