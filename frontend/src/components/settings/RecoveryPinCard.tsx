'use client';

import { KeyRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { validateRecoveryPin } from '@shared/signup';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { RecoveryPinFields } from '@/components/RecoveryPinFields';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

/** The signed-in owner's own recovery PIN. */
export default function RecoveryPinCard() {
  const t = useTranslations('setup');
  const tp = useTranslations('recovery');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [isSet, setIsSet] = useState<boolean | null>(null);
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');

  useEffect(() => {
    api.get('/auth/recovery-pin').then((res) => setIsSet(res.data.set)).catch(() => {});
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!validateRecoveryPin(pin) || pin !== confirm) return void toast.error(tp('pinMismatch'));
    try {
      await api.put('/auth/recovery-pin', { current_password: password, pin });
      setIsSet(true);
      setPassword('');
      setPin('');
      setConfirm('');
      toast.success(tp('pinSaved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  return (
    <Section icon={KeyRound} color="accent" title={t('recoveryPin')}>
      <form onSubmit={save} className="grid gap-4 p-5 sm:grid-cols-2">
        {isSet !== null && <p className="text-sm font-medium sm:col-span-2">{isSet ? tp('pinSet') : tp('pinNotSet')}</p>}
        <RecoveryPinFields pin={pin} confirm={confirm} onPin={setPin} onConfirm={setConfirm} />
        <Field label={tp('currentPassword')} htmlFor="recovery_current_password">
          <Input id="recovery_current_password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <div className="sm:col-span-2"><Button type="submit">{tp('savePin')}</Button></div>
      </form>
    </Section>
  );
}
