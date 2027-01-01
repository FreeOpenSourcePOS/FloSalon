'use client';

/** What the actions of the drawer share: the effect in words, one way of sending, and what a stale copy does. */
import axios from 'axios';
import type { PrepaidHolding } from '@shared/prepaid-types';
import { useState, type FormEvent, type ReactNode } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import type { Approver } from '@/lib/types';

export interface ActionProps {
  held: PrepaidHolding;
  /** Saved: the holding to show from now on, which is another one after a new code. */
  onDone: (id: string) => void;
  /** Reads the holding again. */
  reload: () => Promise<void>;
  onClose: () => void;
}

interface Refusal { code?: string; approvers?: Approver[] }

/** A refusal leaves what was typed; one because of a newer copy reads that copy first. */
export function useAction({ held, onDone, reload }: ActionProps) {
  const t = useTranslations('prepaid');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);

  async function send(path: string, body: object, onError?: (data: Refusal | undefined) => boolean) {
    setBusy(true);
    setStale(false);
    try {
      const { data } = await api.post(`/prepaid/${held.id}/${path}`, { version: held.version, ...body });
      toast.success(tc('done'));
      onDone(data.holding.id);
    } catch (err) {
      const answer = axios.isAxiosError(err) ? err.response : undefined;
      if (!onError?.(answer?.data)) {
        if (answer?.status === 409) await reload();
        if (answer?.data?.code === 'stale') setStale(true);
        else toast.error(apiError(err, tc('saveFailed')));
      }
    }
    setBusy(false);
  }
  return { busy, send, notice: stale ? <Notice role="status">{t('stale')}</Notice> : null };
}

export function ActionForm({ title, effect, notice, busy, blocked, destructive, onSubmit, onClose, children }: {
  title: string; effect: string; notice: ReactNode; busy: boolean; blocked?: boolean; destructive?: boolean;
  onSubmit: () => void; onClose: () => void; children?: ReactNode;
}) {
  const tc = useTranslations('common');
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!blocked) onSubmit();
  }
  return (
    <form onSubmit={submit} aria-label={title} className="space-y-3 rounded-xl border border-border p-3.5">
      <h3 className="font-semibold">{title}</h3>
      {notice}
      {children}
      <p className="text-sm text-muted-foreground" role="status">{effect}</p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={onClose}>{tc('back')}</Button>
        <Button type="submit" variant={destructive ? 'destructive' : 'default'} className="flex-1" disabled={busy || blocked}>{title}</Button>
      </div>
    </form>
  );
}

export function Reason({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useTranslations('payments');
  return (
    <Field label={t('reason')} htmlFor="prepaid_reason">
      <Input id="prepaid_reason" required maxLength={200} value={value} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}
