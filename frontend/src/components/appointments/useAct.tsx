'use client';

/**
 * Sends a change and answers what comes back: clashes and "who does it" open a dialog that sends it again,
 * a change by someone else reloads. Nothing is sent while a dialog is open.
 */
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { problemOf, useFailure, type Accept, type PlacedClash } from './api';
import { BookOver, ClashList } from './clash';

export type Extra = Accept & { staff_id?: string };

type Pending = { retry: (more: Extra) => void } & (
  | { clashes: PlacedClash[] }
  | { people: { id: string; name: string }[] }
);

export function useAct(reload: () => Promise<void> | void) {
  const t = useTranslations('calendar');
  const failure = useFailure();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);

  async function run<T>(request: (extra: Extra) => Promise<T>, done?: (data: T) => void, extra: Extra = {}) {
    setBusy(true);
    setPending(null);
    const retry = (more: Extra) => void run(request, done, { ...extra, ...more });
    try {
      const data = await request(extra);
      await reload();
      done?.(data);
    } catch (error) {
      const problem = problemOf(error);
      if (problem?.code === 'clash') setPending({ retry, clashes: problem.clashes });
      else if (problem?.code === 'needs_person') setPending({ retry, people: problem.free_people });
      else toast.error(failure(error));
      await reload();
    }
    setBusy(false);
  }

  const dialog = (
    <Modal open={!!pending} onClose={() => setPending(null)} title={pending && 'people' in pending ? t('choosePerson') : t('clashTitle')}>
      {pending && 'clashes' in pending && (
        <div className="space-y-4">
          <ClashList clashes={pending.clashes} />
          <BookOver clashes={pending.clashes} busy={busy} onAccept={pending.retry} />
        </div>
      )}
      {pending && 'people' in pending && (
        <div className="space-y-2">
          {!pending.people.length && <p className="text-sm">{t('nobodyFree')}</p>}
          {pending.people.map((person) => (
            <Button key={person.id} variant="outline" className="w-full justify-start" onClick={() => pending.retry({ staff_id: person.id })}>
              <Avatar name={person.name} /> {person.name}
            </Button>
          ))}
        </div>
      )}
    </Modal>
  );
  return { run, busy, pending: !!pending, dialog };
}
