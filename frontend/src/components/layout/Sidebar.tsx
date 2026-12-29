'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  CalendarDays,
  LayoutDashboard,
  ShoppingCart,
  ClipboardList,
  Package,
  Users,
  UserCog,
  Settings,
  LifeBuoy,
  LogOut,
  PanelLeft,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { PermissionId } from '@shared/permissions';
import { cleanPath, PAGE_PERMISSIONS } from '@/lib/navigation';
import { useAuthStore } from '@/store/auth';
import { cn } from '@/lib/utils';

const NAV_ITEMS = [
  { href: '/pos', label: 'pos', icon: ShoppingCart },
  { href: '/appointments', label: 'appointments', icon: CalendarDays },
  { href: '/dashboard', label: 'dashboard', icon: LayoutDashboard },
  { href: '/orders', label: 'orders', icon: ClipboardList },
  { href: '/products', label: 'services', icon: Package },
  { href: '/customers', label: 'customers', icon: Users },
  { href: '/staff', label: 'staff', icon: UserCog },
  { href: '/settings', label: 'settings', icon: Settings },
] as const;

export default function Sidebar() {
  const t = useTranslations('nav');
  const pathname = cleanPath(usePathname());
  const { user, tenant, logout } = useAuthStore();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    const stored = localStorage.getItem('sidebar_collapsed');
    if (stored === 'true') setCollapsed(true);
  }, []);

  const toggle = () => {
    setCollapsed((prev) => {
      localStorage.setItem('sidebar_collapsed', String(!prev));
      return !prev;
    });
  };

  const can = (permission: PermissionId) => user?.permissions.includes(permission) ?? false;
  // Staff who cannot change settings only get the Support tab there, so the link says so.
  const items = NAV_ITEMS.filter((item) => can(PAGE_PERMISSIONS[item.href])).map((item) =>
    item.href === '/settings' && !can('settings.manage')
      ? { href: item.href, label: t('support'), icon: LifeBuoy }
      : { ...item, label: t(item.label) });

  return (
    <aside
      className={cn(
        'flex flex-col h-screen sticky top-0 bg-[var(--sidebar)] border-e border-[var(--sidebar-border)] transition-all duration-200',
        collapsed ? 'w-16' : 'w-56'
      )}
    >
      <div className="flex items-center justify-between p-3 border-b border-[var(--sidebar-border)]">
        {!collapsed && (
          <div className="min-w-0 me-2">
            <div className="font-semibold truncate">{tenant?.business_name || 'FloSalon'}</div>
            <div className="text-xs text-[var(--muted-foreground)] truncate">{user?.name}</div>
          </div>
        )}
        <button onClick={toggle} className="p-1.5 rounded-md hover:bg-[var(--sidebar-accent)] shrink-0" title={t('toggleSidebar')} aria-label={t('toggleSidebar')}>
          <PanelLeft className="h-4 w-4 rtl:-scale-x-100" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto p-2 space-y-1">
        {items.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                active
                  ? 'bg-[var(--sidebar-accent)] text-[var(--sidebar-accent-foreground)]'
                  : 'text-[var(--sidebar-foreground)] hover:bg-[var(--sidebar-accent)]'
              )}
              title={collapsed ? item.label : undefined}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed && <span className="truncate">{item.label}</span>}
            </Link>
          );
        })}
      </nav>

      <div className="p-2 border-t border-[var(--sidebar-border)]">
        <button
          onClick={logout}
          className="flex items-center gap-3 w-full rounded-md px-3 py-2 text-sm font-medium text-[var(--sidebar-foreground)] hover:bg-[var(--sidebar-accent)]"
          title={collapsed ? t('logout') : undefined}
        >
          <LogOut className="h-4 w-4 shrink-0 rtl:-scale-x-100" />
          {!collapsed && <span>{t('logout')}</span>}
        </button>
      </div>
    </aside>
  );
}
