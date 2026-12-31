'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useAuthStore } from '@/store/auth';
import { AuthScreen } from '@/components/AuthScreen';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

export default function LoginPage() {
  const t = useTranslations('auth');
  const apiError = useApiError();
  const login = useAuthStore((state) => state.login);
  const [identifier, setIdentifier] = useState('');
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
    <AuthScreen title={t('signInTitle')} className="max-w-sm">
      <form onSubmit={handleSubmit} className="space-y-4">
        <Field label={t('emailOrPhone')} htmlFor="identifier">
          <Input id="identifier" dir="ltr" autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} required autoFocus />
        </Field>
        <Field label={t('password')} htmlFor="password">
          <Input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <Button type="submit" size="xl" className="w-full" disabled={loading}>
          {loading ? t('signingIn') : t('signIn')}
        </Button>
      </form>
    </AuthScreen>
  );
}
