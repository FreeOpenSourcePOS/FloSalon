'use client';

/** The list behind `?`. */
import { useTranslations } from 'use-intl';
import { Modal } from '@/components/ui/modal';

const DESK = [
  ['D', 'day'], ['W', 'week'], ['R', 'rooms'], ['L', 'list'], ['T', 'today'], ['[  ]', 'step'], ['N', 'new'], ['K', 'walkIn'],
  ['/', 'search'], ['↑ ↓ ← →', 'arrows'], ['Enter', 'open'], ['M', 'move'], ['Shift + M', 'moveVisit'], ['+  −', 'length'],
  ['Esc', 'cancel'], ['?', 'help'],
] as const;

/** What someone reading their own day and week can use. */
const OWN = ['D', 'W', 'T', '[  ]', '↑ ↓ ← →', 'Enter', 'Esc', '?'];

export function KeysHelp({ open, onClose, canManage }: { open: boolean; onClose: () => void; canManage: boolean }) {
  const t = useTranslations('calendar');
  return (
    <Modal open={open} onClose={onClose} title={t('keys.title')}>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
        {DESK.filter(([key]) => canManage || OWN.includes(key)).map(([key, what]) => (
          <div key={key} className="contents">
            <dt><kbd className="whitespace-pre rounded-md border border-border bg-secondary px-2 py-0.5 font-mono text-xs" dir="ltr">{key}</kbd></dt>
            <dd>{t(`keys.${what}`)}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}
