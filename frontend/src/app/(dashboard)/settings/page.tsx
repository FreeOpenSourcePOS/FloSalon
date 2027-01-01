'use client';

import { BadgePercent, Clock, DatabaseBackup, Gift, HandCoins, Layers, LifeBuoy, MessageSquareText, Palette, Percent, Printer, Smartphone, Store, type LucideIcon } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { PermissionId } from '@shared/permissions';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import AppearanceTab from '@/components/settings/AppearanceTab';
import BackupTab from '@/components/settings/BackupTab';
import BusinessTab from '@/components/settings/BusinessTab';
import CommissionTab from '@/components/settings/CommissionTab';
import DiscountsTab from '@/components/settings/DiscountsTab';
import ConnectTab from '@/components/settings/ConnectTab';
import LoyaltyTab from '@/components/settings/LoyaltyTab';
import MessagesTab from '@/components/settings/MessagesTab';
import PrepaidPlansTab from '@/components/settings/PrepaidPlansTab';
import PrintersTab from '@/components/settings/PrintersTab';
import ScheduleTab from '@/components/settings/ScheduleTab';
import SupportTab from '@/components/settings/SupportTab';
import TaxTab from '@/components/settings/TaxTab';
import { PageHeader } from '@/components/ui/page-header';

const TABS = [
  { key: 'business', icon: Store, permission: 'settings.manage', Panel: BusinessTab },
  { key: 'appearance', icon: Palette, permission: 'settings.manage', Panel: AppearanceTab },
  { key: 'workingHours', icon: Clock, permission: 'schedule.manage', Panel: ScheduleTab },
  { key: 'tax', icon: Percent,permission: 'tax.manage', Panel: TaxTab },
  { key: 'prepaid', icon: Layers, permission: 'catalog.manage', Panel: PrepaidPlansTab },
  { key: 'loyalty', icon: Gift, permission: 'settings.manage', Panel: LoyaltyTab },
  { key: 'messages', icon: MessageSquareText, permission: 'settings.manage', Panel: MessagesTab },
  { key: 'discounts', icon: BadgePercent, permission: 'settings.manage', Panel: DiscountsTab },
  { key: 'commission', icon: HandCoins, permission: 'pay.manage', Panel: CommissionTab },
  { key: 'printers', icon: Printer, permission: 'printers.manage', Panel: PrintersTab },
  { key: 'phoneAccess', icon: Smartphone, permission: 'mobile-access.manage', Panel: ConnectTab },
  { key: 'backup', icon: DatabaseBackup, permission: 'database.manage', Panel: BackupTab },
  { key: 'support', icon: LifeBuoy, permission: 'support.use', Panel: SupportTab },
] as const satisfies readonly { key: string; icon: LucideIcon; permission: PermissionId; Panel: React.ComponentType }[];

export default function SettingsPage() {
  return <Suspense><Settings /></Suspense>;
}

function Settings() {
  const t = useTranslations('settings');
  const ts = useTranslations('sell.plans');
  const tm = useTranslations('daily');
  const label = (key: (typeof TABS)[number]['key']) =>
    (key === 'prepaid' ? ts('title') : key === 'messages' ? tm('messages') : t(`tabs.${key}`));
  const permissions = useAuthStore((state) => state.user?.permissions) ?? [];
  const tabs = TABS.filter((entry) => permissions.includes(entry.permission));
  // Other places open a tab with ?tab=<key>.
  const linked = useSearchParams().get('tab');
  const [selected, setSelected] = useState<string | null>(linked);
  useEffect(() => setSelected(linked), [linked]);
  const active = tabs.find((entry) => entry.key === selected) ?? tabs[0];
  if (!active) return null;

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <PageHeader title={tabs.length > 1 ? t('title') : label(active.key)} />
      <div className={cn('grid items-start gap-5', tabs.length > 1 && 'lg:grid-cols-[13rem_minmax(0,1fr)]')}>
        {tabs.length > 1 && (
          <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 lg:sticky lg:top-0 lg:flex-col">
            {tabs.map((entry) => (
              <button
                key={entry.key}
                type="button"
                role="tab"
                aria-selected={entry === active}
                // The address follows, so that the menu can bring back a tab left since.
                onClick={() => { setSelected(entry.key); window.history.replaceState(null, '', `?tab=${entry.key}`); }}
                className={cn(
                  'flex min-h-10 items-center gap-3 rounded-xl px-3 py-2 text-start text-sm font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  entry === active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-secondary hover:text-foreground',
                )}
              >
                <entry.icon aria-hidden="true" className="size-4 shrink-0" />
                {label(entry.key)}
              </button>
            ))}
          </div>
        )}
        <div role={tabs.length > 1 ? 'tabpanel' : undefined} aria-label={tabs.length > 1 ? label(active.key) : undefined} className="min-w-0"><active.Panel /></div>
      </div>
    </div>
  );
}
