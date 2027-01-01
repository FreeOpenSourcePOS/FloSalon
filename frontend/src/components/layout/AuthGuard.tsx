'use client';

import { useEffect } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { canOpen, cleanPath, firstScreen } from '@/lib/navigation';
import { useAuthStore } from '@/store/auth';

const PUBLIC_PATHS = ['/auth/login', '/setup'];

export default function AuthGuard({ children }: { children: React.ReactNode }) {
  const t = useTranslations('common');
  const router = useRouter();
  const pathname = cleanPath(usePathname());
  const { user, loading, needsSetup, loadFromStorage } = useAuthStore();

  useEffect(() => {
    loadFromStorage();
  }, [loadFromStorage]);

  let redirect: string | null = null;
  if (!loading) {
    if (needsSetup) redirect = pathname === '/setup' ? null : '/setup';
    else if (!user) redirect = pathname === '/auth/login' ? null : '/auth/login';
    else if (pathname === '/' || PUBLIC_PATHS.includes(pathname) || !canOpen(pathname, user.permissions)) redirect = firstScreen(user.permissions, window.matchMedia('(max-width: 767px)').matches);
  }

  useEffect(() => {
    if (redirect) router.replace(redirect);
  }, [redirect, router]);

  // Rendering a page the user is being sent away from would fire requests the API refuses.
  if (loading || redirect) {
    return (
      <div className="flex h-screen items-center justify-center text-sm text-muted-foreground">
        {t('loading')}
      </div>
    );
  }

  return <>{children}</>;
}
