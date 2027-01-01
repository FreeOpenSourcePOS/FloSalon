'use client';

/** Why a service cannot simply be started, and starting it anyway with a reason (and approval after a reaction). */
import { useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { PatchTestRefusal, PatchTestSkip } from '@shared/client-types';
import { ApprovalFields, useApproval } from '@/components/tickets/DiscountDialog';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useApiError } from '@/hooks/useApiError';
import { usePatchText, WarningBox } from './ClientAlerts';

export function PatchTestDialog({ refusal, send, onClose }: {
  refusal: PatchTestRefusal;
  /** Starts again with the reason; throws what the server refuses. */
  send: (skip: PatchTestSkip) => Promise<void>;
  onClose: () => void;
}) {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const patchText = usePatchText();
  const approval = useApproval();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const reacted = refusal.warnings.some((warning) => warning.state === 'reaction');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason.trim()) return;
    setBusy(true);
    try {
      await send({ reason: reason.trim(), approval: approval.approval });
    } catch (err) {
      if (approval.refused(err)) return setBusy(false);
      toast.error(apiError(err, tc('saveFailed')));
    }
    onClose();
  }

  return (
    <Modal open onClose={onClose} title={t('patchNeeded')} className="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <WarningBox>
          {refusal.no_client ? <p>{t('noCard')}</p> : refusal.warnings.map((warning) => <p key={warning.category_id}>{patchText(warning)}</p>)}
        </WarningBox>
        {reacted && <p className="text-sm font-medium">{t('reactionApproval')}</p>}
        <Field label={t('startReason')} htmlFor="patch_reason">
          <Input id="patch_reason" value={reason} maxLength={200} required autoFocus onChange={(e) => setReason(e.target.value)} />
        </Field>
        <ApprovalFields state={approval} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>{tc('back')}</Button>
          <Button type="submit" disabled={busy}>{t('startAnyway')}</Button>
        </div>
      </form>
    </Modal>
  );
}
