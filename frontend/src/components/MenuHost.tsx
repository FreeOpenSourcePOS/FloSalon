'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { PermissionId } from '@shared/permissions';
import { PAGE_PERMISSIONS } from '@/lib/navigation';
import { useAuthStore } from '@/store/auth';

/** Where each entry of the app's menu goes. The File menu's backup entries belong to BackupHost. */
const TARGETS: Record<string, { href: string; permission?: PermissionId }> = {
  'new-order': { href: '/pos' },
  'view-orders': { href: '/orders' },
  'view-appointments': { href: '/appointments' },
  'view-board': { href: '/board' },
  'report-daily': { href: '/dashboard' },
  'settings-business': { href: '/settings?tab=business', permission: 'settings.manage' },
  'settings-tax': { href: '/settings?tab=tax', permission: 'tax.manage' },
  'settings-printer': { href: '/settings?tab=printers', permission: 'printers.manage' },
};

export function MenuHost() {
  const t = useTranslations('board');
  const router = useRouter();
  const user = useAuthStore((state) => state.user);

  useEffect(() => window.electronAPI?.onMenuAction?.((channel) => {
    const target = TARGETS[channel];
    if (!target || !user) return;
    const needed = target.permission ?? PAGE_PERMISSIONS[target.href];
    if (user.permissions.includes(needed)) router.push(target.href);
    else toast.error(t('noAccess'), { id: 'menu' });
  }), [user, router, t]);

  return null;
}
