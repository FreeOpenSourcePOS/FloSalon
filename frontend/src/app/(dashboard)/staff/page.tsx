'use client';

import { useCallback, useEffect, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { PASSWORD_MIN_LENGTH } from '@shared/password-policy';
import { ROLE_KEYS } from '@shared/permissions';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { isPhoneOk } from '@/lib/phone';
import type { Category, Role, StaffMember } from '@/lib/types';
import { useAuthStore, useCan } from '@/store/auth';
import { PhoneInput } from '@/components/PhoneInput';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';

const EMPTY_FORM = { name: '', email: '', phone: '', password: '', role: 'stylist' as Role, pin: '', category_ids: [] as string[] };

export default function StaffPage() {
  const t = useTranslations('staff');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const tr = useTranslations('roles');
  const apiError = useApiError();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const canManageOwners = useCan('staff.privileged.manage');
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const [open, setOpen] = useState(false);
  const [clearPin, setClearPin] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const set = (values: Partial<typeof form>) => setForm((current) => ({ ...current, ...values }));

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/staff', { params: search.trim() ? { search: search.trim() } : {} });
      setStaff(data.staff);
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [search, apiError, tc]);

  useEffect(() => {
    const timer = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  useEffect(() => {
    api.get('/categories').then((res) => setCategories(res.data.categories)).catch(() => {});
  }, []);

  function openForm(member: StaffMember | null) {
    setEditing(member);
    setClearPin(false);
    setForm(member ? {
      name: member.name, email: member.email || '', phone: member.phone || '', password: '', role: member.role, pin: '',
      category_ids: member.category_ids || [],
    } : EMPTY_FORM);
    setOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.email.trim() && !form.phone) {
      toast.error(te('emailOrPhone'));
      return;
    }
    if (!isPhoneOk(form.phone, country)) {
      toast.error(te('invalidPhone'));
      return;
    }
    const { password, pin, ...basic } = form;
    const payload = { ...basic, ...(password ? { password } : {}), ...(clearPin ? { pin: '' } : pin ? { pin } : {}) };
    try {
      if (editing) await api.put(`/staff/${editing.id}`, payload);
      else await api.post('/staff', payload);
      toast.success(editing ? t('updated') : t('added'));
      setOpen(false);
      load();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  async function toggleActive(member: StaffMember) {
    try {
      await api.put(`/staff/${member.id}`, { is_active: member.is_active !== 1 });
      load();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  const categoryNames = (ids: string[] = []) =>
    categories.filter((category) => ids.includes(category.id)).map((category) => category.name).join(', ');

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold">{t('title')}</h1>
        <Button onClick={() => openForm(null)}>
          <Plus className="h-4 w-4" /> {t('add')}
        </Button>
      </div>

      <div className="relative mb-4 max-w-sm">
        <Search className="absolute start-2.5 top-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
        <Input placeholder={t('search')} aria-label={t('search')} value={search} onChange={(e) => setSearch(e.target.value)} className="ps-8" />
      </div>

      <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
        <table className="w-full text-sm">
          <thead className="bg-[var(--secondary)]">
            <tr>
              <th className="p-3 text-start">{tc('name')}</th>
              <th className="p-3 text-start">{tc('phone')}</th>
              <th className="p-3 text-start">{tc('email')}</th>
              <th className="p-3 text-start">{t('role')}</th>
              <th className="p-3 text-start">{t('categories')}</th>
              <th className="p-3 text-start">{tc('status')}</th>
              <th className="p-3"></th>
            </tr>
          </thead>
          <tbody>
            {staff.map((s) => (
              <tr key={s.id} className="border-t border-[var(--border)] hover:bg-[var(--secondary)]">
                <td className="p-3 font-medium">{s.name}</td>
                <td className="p-3"><bdi dir="ltr">{s.phone || '—'}</bdi></td>
                <td className="p-3"><bdi dir="ltr">{s.email || '—'}</bdi></td>
                <td className="p-3">{tr(s.role)}{s.has_pin && <Badge className="ms-2">PIN</Badge>}</td>
                <td className="p-3 text-[var(--muted-foreground)]">{categoryNames(s.category_ids) || t('allCategories')}</td>
                <td className="p-3">
                  <Badge tone={s.is_active === 1 ? 'success' : 'neutral'}>{s.is_active === 1 ? tc('active') : tc('inactive')}</Badge>
                </td>
                <td className="p-3 text-end space-x-3 whitespace-nowrap rtl:space-x-reverse">
                  {(s.role !== 'owner' || canManageOwners) && (
                    <>
                      <button className="text-sm underline" onClick={() => openForm(s)}>{tc('edit')}</button>
                      <button className="text-sm underline" onClick={() => toggleActive(s)}>
                        {s.is_active === 1 ? t('deactivate') : t('reactivate')}
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {staff.length === 0 && (
              <tr><td colSpan={7} className="p-6 text-center text-[var(--muted-foreground)]">{tc('noResults')}</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? t('edit') : t('add')}>
        <form onSubmit={handleSubmit} className="space-y-3">
          <Field label={tc('name')} htmlFor="staff_name">
            <Input id="staff_name" value={form.name} onChange={(e) => set({ name: e.target.value })} required />
          </Field>
          <Field label={tc('phone')} htmlFor="staff_phone">
            <PhoneInput id="staff_phone" value={form.phone} onChange={(phone) => set({ phone })} defaultCountry={country} />
          </Field>
          <Field label={tc('email')} htmlFor="staff_email" hint={t('signInHint')}>
            <Input id="staff_email" type="email" dir="ltr" value={form.email} onChange={(e) => set({ email: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('role')} htmlFor="staff_role">
              <Select id="staff_role" value={form.role} onChange={(e) => set({ role: e.target.value as Role })}>
                {ROLE_KEYS.filter((role) => role !== 'owner' || canManageOwners).map((role) => <option key={role} value={role}>{tr(role)}</option>)}
              </Select>
            </Field>
            <Field label={editing ? t('newPassword') : t('password')} htmlFor="staff_password" hint={editing ? t('keepBlank') : undefined}>
              <Input id="staff_password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => set({ password: e.target.value })} required={!editing} minLength={PASSWORD_MIN_LENGTH} />
            </Field>
          </div>
          <Field label={t('pin')} htmlFor="staff_pin" hint={editing?.has_pin ? t('keepBlank') : undefined}>
            <Input
              id="staff_pin" type="password" dir="ltr" inputMode="numeric" autoComplete="off" pattern="[0-9]{4,8}" title={t('pin')} maxLength={8}
              value={form.pin} disabled={clearPin} onChange={(e) => set({ pin: e.target.value.replace(/\D/g, '') })}
            />
          </Field>
          {editing?.has_pin && <Check id="staff_clear_pin" label={t('clearPin')} checked={clearPin} onChange={setClearPin} />}
          {categories.length > 0 && (
            <fieldset>
              <legend className="text-sm font-medium">{t('categories')}</legend>
              <p className="mb-2 text-xs text-[var(--muted-foreground)]">{t('categoriesHint')}</p>
              <div className="grid max-h-40 grid-cols-2 gap-2 overflow-y-auto">
                {categories.map((category) => (
                  <Check
                    key={category.id}
                    id={`staff_category_${category.id}`}
                    label={category.name}
                    checked={form.category_ids.includes(category.id)}
                    onChange={(checked) => set({
                      category_ids: checked ? [...form.category_ids, category.id] : form.category_ids.filter((id) => id !== category.id),
                    })}
                  />
                ))}
              </div>
            </fieldset>
          )}
          <Button type="submit" className="w-full">{tc('save')}</Button>
        </form>
      </Modal>
    </div>
  );
}
