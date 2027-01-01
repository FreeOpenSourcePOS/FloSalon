'use client';

/** Erasing a client on request: what goes, what stays, and what has to be settled first. */
import axios from 'axios';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Check } from '@/components/ui/field';
import { Modal } from '@/components/ui/modal';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import { WarningBox } from './ClientAlerts';

export function EraseDialog({ id, name, onClose, onErased }: { id: string; name: string; onClose: () => void; onErased: () => void }) {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const mayCancel = useCan('prepaid.cancel');
  const [refused, setRefused] = useState<'unpaid_ticket' | 'coming_appointment' | 'has_balance' | null>(null);
  const [cancelBalances, setCancelBalances] = useState(false);
  const [busy, setBusy] = useState(false);

  async function erase() {
    setBusy(true);
    try {
      await api.delete(`/customers/${id}`, { data: cancelBalances ? { cancel_balances: true } : {} });
      toast.success(t('erasedDone'));
      onErased();
    } catch (err) {
      const code = axios.isAxiosError(err) ? err.response?.data?.code : undefined;
      if (code === 'unpaid_ticket' || code === 'coming_appointment' || code === 'has_balance') setRefused(code);
      else toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={t('eraseTitle', { name })}>
      <div className="space-y-4 text-sm">
        <div>
          <h3 className="font-semibold">{t('eraseGoesTitle')}</h3>
          <p>{t('eraseGoes')}</p>
        </div>
        <div>
          <h3 className="font-semibold">{t('eraseStaysTitle')}</h3>
          <p>{t('eraseStays')}</p>
        </div>
        <p>{t('eraseBackups')}</p>
        <p className="font-semibold">{t('cannotUndo')}</p>
        {refused && (
          <WarningBox>
            <p>{t(`refused.${refused}`)}</p>
            {refused === 'has_balance' && (mayCancel
              ? <Check id="erase_cancel" label={t('cancelLeft')} checked={cancelBalances} onChange={setCancelBalances} />
              : <p>{t('askOwner')}</p>)}
          </WarningBox>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose}>{tc('back')}</Button>
          <Button variant="destructive" disabled={busy || (refused === 'has_balance' && !cancelBalances)} onClick={() => void erase()}>{t('erase')}</Button>
        </div>
      </div>
    </Modal>
  );
}
