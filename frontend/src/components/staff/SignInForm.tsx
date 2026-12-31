'use client';

import axios from 'axios';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { PASSWORD_MIN_LENGTH } from '@shared/password-policy';
import { ROLE_KEYS } from '@shared/permissions';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { SHOWN } from '@/lib/features';
import { isPhoneOk } from '@/lib/phone';
import type { Role, StaffMember } from '@/lib/types';
import { useAuthStore, useCan } from '@/store/auth';
import { PhoneInput } from '@/components/PhoneInput';
import { Button } from '@/components/ui/button';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';

/** Gives, changes or removes the sign-in of one person. */
export function SignInForm({ member, onSaved }: { member: StaffMember; onSaved: () => void }) {
  const t = useTranslations('staff');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const tr = useTranslations('roles');
  const apiError = useApiError();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const canManageOwners = useCan('staff.privileged.manage');
  const [email, setEmail] = useState(member.email ?? '');
  // A new sign-in starts from the person's own number.
  const [phone, setPhone] = useState((member.signin_phone ?? (member.email ? '' : member.phone)) ?? '');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>(member.role);
  const [pin, setPin] = useState('');
  const [clearPin, setClearPin] = useState(false);
  const [version, setVersion] = useState(member.version);
  const [saving, setSaving] = useState(false);

  async function send(request: () => Promise<unknown>) {
    setSaving(true);
    try {
      await request();
      toast.success(tc('saved'));
      onSaved();
    } catch (err) {
      const stale = axios.isAxiosError(err) && err.response?.data?.code === 'stale';
      if (stale) setVersion(err.response!.data.current.version);
      toast.error(stale ? t('staleAgain') : apiError(err, tc('saveFailed')));
      setSaving(false);
    }
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!email.trim() && !phone) { toast.error(te('emailOrPhone')); return; }
    if (!isPhoneOk(phone, country)) { toast.error(te('invalidPhone')); return; }
    const body = { email, phone, role, version, ...(password ? { password } : {}), ...(clearPin ? { pin: '' } : pin ? { pin } : {}) };
    void send(() => api.put(`/staff/${member.id}/signin`, body));
  }

  if (member.left_on) return <p className="text-sm text-muted-foreground">{t('signInLeft')}</p>;

  return (
    <form onSubmit={save} className="space-y-4">
      <p className="text-sm font-medium">{member.sign_in ? t('canSignIn') : t('cannotSignIn')}</p>
      <Field label={tc('email')} htmlFor="signin_email" hint={t('signInHint')}>
        <Input id="signin_email" type="email" dir="ltr" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label={tc('phone')} htmlFor="signin_phone">
        <PhoneInput id="signin_phone" value={phone} onChange={setPhone} defaultCountry={country} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('role')} htmlFor="signin_role">
          <Select id="signin_role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLE_KEYS.filter((key) => (key !== 'owner' || canManageOwners)
              && (SHOWN.newRoles || key === member.role || (key !== 'assistant' && key !== 'accountant'))).map((key) => <option key={key} value={key}>{tr(key)}</option>)}
          </Select>
        </Field>
        <Field label={member.sign_in ? t('newPassword') : t('password')} htmlFor="signin_password" hint={member.sign_in ? t('keepBlank') : undefined}>
          <Input id="signin_password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required={!member.sign_in} minLength={PASSWORD_MIN_LENGTH} />
        </Field>
      </div>
      <Field label={t('pin')} htmlFor="signin_pin" hint={member.has_pin ? t('keepBlank') : undefined}>
        <Input
          id="signin_pin" type="password" dir="ltr" inputMode="numeric" autoComplete="off" pattern="[0-9]{4,8}" title={t('pin')} maxLength={8}
          value={pin} disabled={clearPin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
        />
      </Field>
      {member.has_pin && <Check id="signin_clear_pin" label={t('clearPin')} checked={clearPin} onChange={setClearPin} />}
      <Button type="submit" size="lg" className="w-full" disabled={saving}>{member.sign_in ? tc('save') : t('giveSignIn')}</Button>
      {member.sign_in && (
        <div className="space-y-1 border-t border-border pt-4">
          <Button type="button" variant="outline" className="w-full" disabled={saving} onClick={() => void send(() => api.delete(`/staff/${member.id}/signin`))}>
            {t('removeSignIn')}
          </Button>
          <p className="text-xs text-muted-foreground">{t('removeSignInHint', { name: member.name })}</p>
        </div>
      )}
    </form>
  );
}
