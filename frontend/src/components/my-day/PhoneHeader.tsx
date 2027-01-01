'use client';

/** The page's own header on a phone, where there is no side menu. */
import { CalendarDays, HandCoins, LifeBuoy, LogOut, Menu as MenuIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import { canOpen } from '@/lib/navigation';
import { useAuthStore } from '@/store/auth';

export function PhoneHeader() {
  const t = useTranslations('myday');
  const tn = useTranslations('nav');
  const tp = useTranslations('pay');
  const { user, tenant, logout } = useAuthStore();
  const permissions = user?.permissions ?? [];

  return (
    <div className="flex items-center gap-3 md:hidden">
      <p className="min-w-0 flex-1 truncate text-base font-semibold">{tenant?.business_name || 'FloSalon'}</p>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="outline" size="icon" className="size-11" aria-label={t('menu')}>
            <MenuIcon aria-hidden="true" className="size-5" />
          </Button>
        </MenuTrigger>
        <MenuContent align="end">
          {canOpen('/pay', permissions) && <MenuItem asChild className="min-h-11 text-base"><Link href="/pay"><HandCoins /> {tp('mine')}</Link></MenuItem>}
          <MenuItem asChild className="min-h-11 text-base"><Link href="/appointments"><CalendarDays /> {tn('appointments')}</Link></MenuItem>
          <MenuItem asChild className="min-h-11 text-base"><Link href="/settings?tab=support"><LifeBuoy /> {tn('support')}</Link></MenuItem>
          <MenuSeparator />
          <MenuItem destructive className="min-h-11 text-base" onSelect={logout}><LogOut className="rtl:-scale-x-100" /> {tn('logout')}</MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}
