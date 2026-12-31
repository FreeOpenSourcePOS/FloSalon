'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { Printer, Smartphone } from 'lucide-react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { cleanPath } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { useAuthStore, useCan } from '@/store/auth';
import { useConnectStore } from '@/store/connect';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';

const REFRESH_MS = 60_000;

type PrinterState = 'online' | 'offline' | 'unknown' | 'paper_out' | 'cover_open';
type Light = 'good' | 'bad' | 'none';

/** Who is signed in, and whether the receipt printer and phone reports are working. */
export default function StatusBar() {
  const t = useTranslations('pos');
  const tr = useTranslations('roles');
  const tp = useTranslations('printers');
  const tc = useTranslations('connect');
  const pathname = cleanPath(usePathname());
  const user = useAuthStore((state) => state.user);
  const managesPrinters = useCan('printers.manage');
  const managesPhones = useCan('mobile-access.manage');
  const { status: connect, stale, refresh: refreshConnect } = useConnectStore();
  // undefined until the first answer; null when no printer is set up.
  const [printer, setPrinter] = useState<{ name: string; state: PrinterState } | null>();

  // Also runs on every page change, so a printer added in Settings shows up right away.
  useEffect(() => {
    let current = true;
    const refresh = async () => {
      if (document.hidden) return;
      if (managesPhones) void refreshConnect();
      try {
        const { data } = await api.get('/printers');
        const main = data.printers.find((entry: { is_default: number }) => entry.is_default) ?? data.printers[0];
        if (!main) {
          if (current) setPrinter(null);
          return;
        }
        // Only people who manage printers may ask a printer for its state.
        const state: PrinterState = managesPrinters
          ? await api.get(`/printers/${main.id}/status`).then((res) => res.data.status, () => 'unknown')
          : 'unknown';
        if (current) setPrinter({ name: main.name, state });
      } catch {
        // Keeps showing the last known state.
      }
    };
    void refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => { current = false; clearInterval(timer); };
  }, [pathname, managesPrinters, managesPhones, refreshConnect]);

  if (!user) return null;
  const connected = connect?.connection === 'connected' && !stale;

  return (
    <footer className="flex h-9 shrink-0 items-center gap-2 border-t border-border bg-card px-4 text-xs">
      <Avatar name={user.name} className="size-6 text-[0.625rem]" />
      <span className="truncate font-medium">{user.name}</span>
      <Badge>{tr(user.role)}</Badge>
      <div className="ms-auto flex min-w-0 items-center gap-1">
        {managesPhones && connect?.enabled && (
          <Item href="/settings?tab=phoneAccess" light={connected ? 'good' : 'bad'} icon={<Smartphone className="size-3.5" />}>
            <bdi>RevFlo</bdi> · {connected ? tc('statusConnected') : tp('status.offline')}
          </Item>
        )}
        {printer !== undefined && (
          <Item
            href={managesPrinters ? '/settings?tab=printers' : undefined}
            light={!printer || printer.state === 'unknown' ? 'none' : printer.state === 'online' ? 'good' : 'bad'}
            icon={<Printer className="size-3.5" />}
          >
            {printer ? <><bdi>{printer.name}</bdi>{printer.state !== 'unknown' && ` · ${tp(`status.${printer.state}`)}`}</> : t('noPrinter')}
          </Item>
        )}
      </div>
    </footer>
  );
}

function Item({ href, light, icon, children }: { href?: string; light: Light; icon: ReactNode; children: ReactNode }) {
  const content = (
    <>
      {icon}
      {light !== 'none' && <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', light === 'good' ? 'bg-emerald-500' : 'bg-red-500')} />}
      <span className="truncate">{children}</span>
    </>
  );
  const className = 'flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-muted-foreground';
  if (!href) return <span className={className}>{content}</span>;
  return (
    <Link href={href} className={cn(className, 'outline-none transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring')}>
      {content}
    </Link>
  );
}
