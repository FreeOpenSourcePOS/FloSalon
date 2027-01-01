'use client';

/** Clashes in words, and booking over them for those who may. */
import { CircleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCan } from '@/store/auth';
import type { Accept, PlacedClash } from './api';

export function ClashList({ clashes }: { clashes: PlacedClash[] }) {
  const t = useTranslations('calendar');
  const types = [...new Set(clashes.map((clash) => clash.type))];
  if (!types.length) return null;
  return (
    <ul className="space-y-0.5 text-xs font-medium text-destructive">
      {types.map((type) => (
        <li key={type} className="flex gap-1">
          <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          {t(`clash.${type}`)}
        </li>
      ))}
    </ul>
  );
}

/** "Book anyway" for warnings; with a reason for overrides, only for those allowed. Nothing for the rest. */
export function BookOver({ clashes, busy, onAccept }: {
  clashes: PlacedClash[];
  busy: boolean;
  onAccept: (accept: Accept) => void;
}) {
  const t = useTranslations('calendar');
  const tm = useTranslations('myday');
  const canManage = useCan('appointments.manage');
  const canOverride = useCan('appointments.override');
  const [reason, setReason] = useState('');
  const id = useId();
  const override = clashes.some((clash) => clash.severity === 'override');
  if (clashes.some((clash) => clash.severity === 'never')) return <p role="status" className="text-sm font-medium">{t('cannotBook')}</p>;
  // The server takes no "anyway" from someone starting their own service.
  if (!canManage) return <p role="status" className="text-sm font-medium">{tm('askDesk')}</p>;
  if (override && !canOverride) return <p role="status" className="text-sm font-medium">{t('onlyManager')}</p>;
  const accept = () => onAccept(override ? { override: { reason: reason.trim() } } : { book_anyway: true });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {override && (
        <Input
          id={id}
          aria-label={t('reason')}
          placeholder={t('reason')}
          maxLength={200}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (reason.trim()) accept(); } }}
          className="min-w-40 flex-1"
        />
      )}
      <Button type="button" disabled={busy || (override && !reason.trim())} onClick={accept}>{t('bookAnyway')}</Button>
    </div>
  );
}
