'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { PASSWORD_MIN_LENGTH } from '@shared/password-policy';
import { RECOVERY_PIN_LENGTH } from '@shared/signup';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { AuthScreen } from '@/components/AuthScreen';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';

const LINK = 'mx-auto block rounded-sm text-sm font-medium text-accent-foreground outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50';

export default function LoginPage() {
  const t = useTranslations('auth');
  const tp = useTranslations('recovery');
  const [identifier, setIdentifier] = useState('');
  const [recovering, setRecovering] = useState(false);

  // Signup and the desktop app's restore send people here afterwards.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('restored')) toast.success(tp('restored'), { id: 'restored', duration: 8000 });
  }, [tp]);

  const tb = useTranslations('backup');
  const [safetyCopy, setSafetyCopy] = useState<string | null>(null);
  useEffect(() => {
    void window.electronAPI?.backup?.restoreNotice().then(setSafetyCopy);
  }, []);

  return (
    <AuthScreen title={recovering ? tp('title') : t('signInTitle')} subtitle={recovering ? tp('hint') : undefined} className="max-w-sm">
      {safetyCopy && (
        <div className="mb-4">
          <Notice role="status">
            <span className="min-w-0 flex-1">
              {tb('safetyCopy')}
              <span dir="ltr" className="mt-1 block select-all break-all text-xs">{safetyCopy}</span>
            </span>
          </Notice>
        </div>
      )}
      {recovering
        ? <RecoveryForm identifier={identifier} onIdentifier={setIdentifier} onBack={() => setRecovering(false)} />
        : <SignInForm identifier={identifier} onIdentifier={setIdentifier} onForgot={() => setRecovering(true)} />}
    </AuthScreen>
  );
}

type Identifier = { identifier: string; onIdentifier: (value: string) => void };

function IdentifierField({ identifier, onIdentifier }: Identifier) {
  const t = useTranslations('auth');
  return (
    <Field label={t('emailOrPhone')} htmlFor="identifier">
      <Input id="identifier" dir="ltr" autoComplete="username" value={identifier} onChange={(e) => onIdentifier(e.target.value)} required autoFocus />
    </Field>
  );
}

function SignInForm({ identifier, onIdentifier, onForgot }: Identifier & { onForgot: () => void }) {
  const t = useTranslations('auth');
  const tp = useTranslations('recovery');
  const apiError = useApiError();
  const login = useAuthStore((state) => state.login);
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      await login(identifier.trim(), password);
    } catch (err) {
      toast.error(apiError(err, t('loginFailed')));
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <IdentifierField identifier={identifier} onIdentifier={onIdentifier} />
      <Field label={t('password')} htmlFor="password">
        <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </Field>
      <Button type="submit" size="xl" className="w-full" disabled={loading}>
        {loading ? t('signingIn') : t('signIn')}
      </Button>
      <button type="button" className={LINK} onClick={onForgot}>{tp('forgot')}</button>
    </form>
  );
}

function RecoveryForm({ identifier, onIdentifier, onBack }: Identifier & { onBack: () => void }) {
  const t = useTranslations('setup');
  const tp = useTranslations('recovery');
  const apiError = useApiError();
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) return void toast.error(t('passwordMismatch'));
    setLoading(true);
    try {
      await api.post('/auth/recover-password', { identifier: identifier.trim(), pin, password });
      toast.success(tp('done'));
      onBack();
    } catch (err) {
      toast.error(apiError(err, t('failed')));
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <IdentifierField identifier={identifier} onIdentifier={onIdentifier} />
      <Field label={t('recoveryPin')} htmlFor="pin">
        <Input id="pin" type="password" inputMode="numeric" autoComplete="off" dir="ltr" maxLength={RECOVERY_PIN_LENGTH} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} required />
      </Field>
      <Field label={tp('newPassword')} htmlFor="new_password">
        <Input id="new_password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={PASSWORD_MIN_LENGTH} />
      </Field>
      <Field label={tp('confirmNewPassword')} htmlFor="confirm_password">
        <Input id="confirm_password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required
          problem={confirm && confirm !== password ? t('passwordMismatch') : undefined} />
      </Field>
      <Button type="submit" size="xl" className="w-full" disabled={loading}>{tp('submit')}</Button>
      <button type="button" className={LINK} onClick={onBack}>{tp('back')}</button>
    </form>
  );
}
