'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import type { PermissionId } from '@shared/permissions';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import AppearanceTab from '@/components/settings/AppearanceTab';
import BusinessTab from '@/components/settings/BusinessTab';
import ConnectTab from '@/components/settings/ConnectTab';
import LoyaltyTab from '@/components/settings/LoyaltyTab';
import PrintersTab from '@/components/settings/PrintersTab';
import SupportTab from '@/components/settings/SupportTab';
import TaxTab from '@/components/settings/TaxTab';

const TABS = [
  { key: 'business', permission: 'settings.manage', Panel: BusinessTab },
  { key: 'appearance', permission: 'settings.manage', Panel: AppearanceTab },
  { key: 'tax', permission: 'tax.manage', Panel: TaxTab },
  { key: 'loyalty', permission: 'settings.manage', Panel: LoyaltyTab },
  { key: 'printers', permission: 'printers.manage', Panel: PrintersTab },
  { key: 'phoneAccess', permission: 'mobile-access.manage', Panel: ConnectTab },
  { key: 'support', permission: 'support.use', Panel: SupportTab },
] as const satisfies readonly { key: string; permission: PermissionId; Panel: React.ComponentType }[];

export default function SettingsPage() {
  const t = useTranslations('settings');
  const permissions = useAuthStore((state) => state.user?.permissions) ?? [];
  const tabs = TABS.filter((entry) => permissions.includes(entry.permission));
  const [selected, setSelected] = useState<string | null>(null);
  const active = tabs.find((entry) => entry.key === selected) ?? tabs[0];
  if (!active) return null;

  return (
    <div>
      <h1 className="text-xl font-semibold mb-4">{tabs.length > 1 ? t('title') : t(`tabs.${active.key}`)}</h1>
      {tabs.length > 1 && (
        <div role="tablist" className="flex flex-wrap gap-x-2 mb-4 border-b border-[var(--border)]">
          {tabs.map((entry) => (
            <button
              key={entry.key}
              role="tab"
              aria-selected={entry === active}
              onClick={() => setSelected(entry.key)}
              className={cn(
                'px-3 py-2 text-sm font-medium border-b-2 -mb-px',
                entry === active ? 'border-[var(--primary)] text-[var(--foreground)]' : 'border-transparent text-[var(--muted-foreground)]'
              )}
            >
              {t(`tabs.${entry.key}`)}
            </button>
          ))}
        </div>
      )}
      <active.Panel />
    </div>
  );
}
