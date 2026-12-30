'use client';

import { X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { cn } from '@/lib/utils';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  className?: string;
}

/** Closes on Escape and on a click outside, keeps the focus inside, and gives it back afterwards. */
export function Modal({ open, onClose, title, children, className }: ModalProps) {
  const t = useTranslations('common');
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        {/* Only the opening moves: callers clear their content as they close. */}
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 animate-in fade-in-0" />
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
          <Dialog.Content
            aria-describedby={undefined}
            className={cn(
              'pointer-events-auto relative flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl border border-border bg-card text-card-foreground shadow-xl outline-none duration-200 animate-in fade-in-0 zoom-in-95',
              className,
            )}
          >
            <Dialog.Title className="shrink-0 border-b border-border py-4 ps-5 pe-14 text-lg font-semibold leading-snug">{title}</Dialog.Title>
            <div className="overflow-y-auto p-5">{children}</div>
            {/* Last in the order, so the first field gets the focus. */}
            <Dialog.Close
              aria-label={t('close')}
              className="absolute end-3.5 top-3.5 inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <X className="size-4" />
            </Dialog.Close>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
