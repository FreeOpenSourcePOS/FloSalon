'use client';

/** Beside the calendar on a desktop, over it on a phone. Escape is handled by the page. */
import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { IconButton } from '@/components/ui/icon-button';

export function SidePanel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const tc = useTranslations('common');
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    // A form focuses its first field itself.
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
  }, [title]);
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={title}
      className="fixed inset-0 z-40 flex min-h-0 flex-col bg-card outline-none lg:static lg:z-auto lg:w-[24rem] lg:shrink-0 lg:rounded-2xl lg:border lg:border-border lg:shadow-sm"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border py-3 pe-3 ps-4">
        <h2 className="min-w-0 truncate text-lg font-semibold">{title}</h2>
        <IconButton icon={X} label={tc('close')} onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
    </aside>
  );
}
