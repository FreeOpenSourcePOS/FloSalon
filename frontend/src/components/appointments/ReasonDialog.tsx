'use client';

/** Asks why, before cancelling, marking a no-show or removing a service. */
import { useState, type FormEvent } from 'react';
import { useTranslations } from 'use-intl';
import { CANCEL_REASONS, type CancelReason } from '@shared/scheduling-types';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useFormat } from '@/hooks/useFormat';
import { ScopeChoice } from './repeat/ScopeChoice';

export type Asking =
  /** `later`: how many later ones of its series could be cancelled too. */
  | { kind: 'cancel'; later?: number }
  | { kind: 'no_show' }
  | { kind: 'remove'; lineId: string; name: string };

export interface Answer {
  reason: CancelReason | '';
  note: string;
  /** Cancel the later ones of the series too. */
  later?: boolean;
}

function ReasonForm({ asking, onAnswer, onClose }: { asking: Asking; onAnswer: (answer: Answer) => void; onClose: () => void }) {
  const t = useTranslations('calendar');
  const [reason, setReason] = useState<CancelReason | ''>('');
  const [note, setNote] = useState('');
  const [forLater, setForLater] = useState(false);
  const tr = useTranslations('repeat');
  const { number } = useFormat();
  const cancel = asking.kind === 'cancel';
  const later = asking.kind === 'cancel' ? asking.later ?? 0 : 0;
  const noteRequired = asking.kind === 'remove' || reason === 'other';

  function submit(event: FormEvent) {
    event.preventDefault();
    onAnswer({ reason, note: note.trim(), later: forLater });
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      {cancel && (
        <Field label={t('reason')} htmlFor="why_reason">
          <Select id="why_reason" value={reason} required onChange={(e) => setReason(e.target.value as CancelReason)}>
            <option value="" />
            {CANCEL_REASONS.map((value) => <option key={value} value={value}>{t(`cancelReason.${value}`)}</option>)}
          </Select>
        </Field>
      )}
      <Field label={asking.kind === 'remove' ? t('reason') : t('note')} htmlFor="why_note">
        <Textarea id="why_note" rows={2} maxLength={asking.kind === 'remove' ? 200 : 500} value={note} required={noteRequired} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {later > 0 && <ScopeChoice legend={tr('cancelWhich')} later={later} value={forLater} onChange={setForLater} />}
      {forLater && <Notice role="status">{tr('willCancel', { count: number(later + 1) })}</Notice>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>{t('goBack')}</Button>
        <Button type="submit" variant="destructive">{t('confirm')}</Button>
      </div>
    </form>
  );
}

export function ReasonDialog({ asking, onAnswer, onClose }: {
  asking: Asking | null;
  onAnswer: (answer: Answer) => void;
  onClose: () => void;
}) {
  const t = useTranslations('calendar');
  const title = !asking ? '' : asking.kind === 'cancel' ? t('action.cancelled')
    : asking.kind === 'no_show' ? t('action.no_show') : t('removeTitle', { name: asking.name });
  return (
    <Modal open={!!asking} onClose={onClose} title={title}>
      {asking && <ReasonForm asking={asking} onAnswer={onAnswer} onClose={onClose} />}
    </Modal>
  );
}
