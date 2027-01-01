'use client';

import { usePathname } from 'next/navigation';
import Sidebar from '@/components/layout/Sidebar';
import StatusBar from '@/components/layout/StatusBar';
import ConnectPairingPrompt from '@/components/settings/ConnectPairingPrompt';
import { cleanPath } from '@/lib/navigation';
import { cn } from '@/lib/utils';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  // On a phone the stylist's own page has the whole screen, and a header of its own.
  const phonePage = cleanPath(usePathname()) === '/my-day';
  const aside = cn('contents', phonePage && 'max-md:hidden');
  return (
    <div className={cn('flex h-screen', phonePage && 'max-md:h-dvh')}>
      <div className={aside}><Sidebar /></div>
      <div className="flex min-w-0 flex-1 flex-col">
        <main className={cn('min-h-0 flex-1 overflow-auto p-6', phonePage && 'max-md:p-3 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))]')}>{children}</main>
        <div className={aside}><StatusBar /></div>
      </div>
      <ConnectPairingPrompt />
    </div>
  );
}
