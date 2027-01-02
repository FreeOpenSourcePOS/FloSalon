'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  BellRing,
  Boxes,
  CalendarDays,
  LayoutDashboard,
  ShoppingCart,
  ClipboardList,
  FileChartColumn,
  Package,
  Users,
  UserCog,
  Settings,
  LifeBuoy,
  LogOut,
  PanelLeft,
  ChevronsUpDown,
  Banknote,
  HandCoins,
  History,
  SquareKanban,
  Ticket,
  Sun,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { PermissionId } from '@shared/permissions';
import { canOpen, cleanPath } from '@/lib/navigation';
import { getLanguageDirection } from '@/lib/i18n/languages';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { usePrefsStore } from '@/store/prefs';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { Tooltip } from '@/components/ui/tooltip';

const NAV_ITEMS = [
  { href: '/pos', label: 'pos', icon: ShoppingCart },
  { href: '/my-day', label: 'myDay', icon: Sun },
  { href: '/appointments', label: 'appointments', icon: CalendarDays },
  { href: '/board', label: 'board', icon: SquareKanban },
  { href: '/reminders', label: 'reminders', icon: BellRing },
  { href: '/dashboard', label: 'dashboard', icon: LayoutDashboard },
  { href: '/reports', label: 'reports', icon: FileChartColumn },
  { href: '/orders', label: 'orders', icon: ClipboardList },
  { href: '/products', label: 'services', icon: Package },
  { href: '/stock', label: 'stock', icon: Boxes },
  { href: '/customers', label: 'customers', icon: Users },
  { href: '/prepaid', label: 'prepaid', icon: Ticket },
  { href: '/staff', label: 'staff', icon: UserCog },
  { href: '/cash', label: 'cash', icon: Banknote },
  { href: '/pay', label: 'pay', icon: HandCoins },
  { href: '/audit', label: 'audit', icon: History },
  { href: '/settings', label: 'settings', icon: Settings },
] as const;

export default function Sidebar() {
  const t = useTranslations('nav');
  const td = useTranslations('daily');
  const tr = useTranslations('reports');
  const tm = useTranslations('myday');
  const ts = useTranslations('stock');
  const pathname = cleanPath(usePathname());
  const { user, tenant, logout } = useAuthStore();
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    const stored = localStorage.getItem('sidebar_collapsed');
    // Small screens start with the icons only, to leave room for the work.
    if (stored === 'true' || (stored === null && window.innerWidth < 1100)) setCollapsed(true);
  }, []);

  const toggle = () => {
    setCollapsed((prev) => {
      localStorage.setItem('sidebar_collapsed', String(!prev));
      return !prev;
    });
  };

  const can = (permission: PermissionId) => user?.permissions.includes(permission) ?? false;
  // Staff who cannot change settings only get the Support tab there, so the link says so.
  const items = NAV_ITEMS.filter((item) => canOpen(item.href, user?.permissions ?? []) && (item.href !== '/my-day' || user?.does_services)).map((item) =>
    item.href === '/settings' && !can('settings.manage')
      ? { href: item.href, label: t('support'), icon: LifeBuoy }
      : { ...item, label: item.label === 'reminders' ? td('title') : item.label === 'reports' ? tr('title') : item.label === 'myDay' ? tm('title') : item.label === 'stock' ? ts('title') : t(item.label) });

  const rtl = getLanguageDirection(usePrefsStore((state) => state.language)) === 'rtl';
  const beside = rtl ? 'left' : 'right';
  const store = tenant?.business_name || 'FloSalon';
  const rowClass = cn(
    'flex h-9 w-full items-center gap-3 rounded-lg text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
    collapsed ? 'justify-center' : 'px-3',
  );

  return (
    <aside
      className={cn(
        'flex h-full shrink-0 flex-col border-e border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200',
        collapsed ? 'w-16' : 'w-56'
      )}
    >
      <div className={cn('flex items-center gap-2.5 p-3', collapsed && 'flex-col')}>
        <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-sidebar-primary font-semibold text-sidebar-primary-foreground shadow-sm">
          {[...store.trim()][0]?.toUpperCase()}
        </span>
        {!collapsed && <span className="min-w-0 flex-1 truncate font-semibold" title={store}>{store}</span>}
        <Tooltip text={t('toggleSidebar')} side={beside}>
          <Button variant="ghost" size="icon-sm" onClick={toggle} aria-label={t('toggleSidebar')} aria-expanded={!collapsed} className="text-muted-foreground">
            <PanelLeft className="size-4 rtl:-scale-x-100" />
          </Button>
        </Tooltip>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-2">
        {items.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.href;
          return (
            <Tooltip key={item.href} text={item.label} side={beside} disabled={!collapsed}>
              <Link
                href={item.href}
                aria-label={collapsed ? item.label : undefined}
                aria-current={active ? 'page' : undefined}
                className={cn(rowClass, active ? 'bg-sidebar-accent text-sidebar-accent-foreground' : 'hover:bg-sidebar-accent/60')}
              >
                <Icon className="size-4 shrink-0" />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </Link>
            </Tooltip>
          );
        })}
      </nav>

      {user && (
        <div className="p-3">
          <Menu>
            <MenuTrigger aria-label={user.name} className={cn(rowClass, 'h-11 data-[state=open]:bg-sidebar-accent', collapsed ? '' : 'bg-sidebar-accent/50 px-2 hover:bg-sidebar-accent')}>
              <Avatar name={user.name} className="bg-sidebar-primary text-sidebar-primary-foreground" />
              {!collapsed && (
                <>
                  <span className="min-w-0 flex-1 truncate text-start">{user.name}</span>
                  <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
                </>
              )}
            </MenuTrigger>
            <MenuContent side="top" align="start">
              <MenuItem asChild><Link href="/settings?tab=support"><LifeBuoy /> {t('support')}</Link></MenuItem>
              <MenuSeparator />
              <MenuItem destructive onSelect={logout}><LogOut className="rtl:-scale-x-100" /> {t('logout')}</MenuItem>
            </MenuContent>
          </Menu>
        </div>
      )}
    </aside>
  );
}
