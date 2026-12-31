'use client';

import { useEffect } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useErrorText } from '@/hooks/useApiError';
import { sessionToken, useBackupActions } from '@/hooks/useBackupActions';
import { useAuthStore, useCan } from '@/store/auth';
import { useBackupStore } from '@/store/backup';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';

/** Answers the File menu on every screen, asks before a restore and tells the owner about a failed automatic backup. */
export function BackupHost() {
  const t = useTranslations('backup');
  const ts = useTranslations('setup');
  const te = useTranslations('errors');
  const errorText = useErrorText();
  const { save, chooseRestore } = useBackupActions();
  const { user, loading, needsSetup } = useAuthStore();
  const allowed = useCan('database.manage');
  const { chosen, restoring } = useBackupStore();

  useEffect(() => window.electronAPI?.onMenuAction?.((channel) => {
    if ((channel !== 'backup-database' && channel !== 'restore-backup') || loading) return;
    if (needsSetup) {
      if (channel === 'restore-backup') useBackupStore.setState({ setupMode: 'restore' });
      else toast(t('nothingYet'), { id: 'backup' });
    } else if (!user) toast.error(t('signInFirst'), { id: 'backup' });
    else if (!allowed) toast.error(te('backupNotAllowed'), { id: 'backup' });
    else if (channel === 'backup-database') void save();
    else void chooseRestore();
  }), [loading, needsSetup, user, allowed, save, chooseRestore, t, te]);

  useEffect(() => {
    if (!allowed) return;
    void window.electronAPI?.backup?.status(sessionToken()).then((status) => {
      if (status.autoError) toast.error(t('autoFailed', { reason: status.autoError }), { id: 'auto-backup', duration: 10000 });
    });
  }, [allowed, t]);

  async function restore() {
    useBackupStore.setState({ restoring: true });
    const reply = await window.electronAPI?.backup?.restore(sessionToken());
    if (reply?.safetyCopy) {
      localStorage.removeItem('token');
      // A full load, so that the language and look come from the restored salon.
      window.location.replace('/auth/login?restored=1');
      return;
    }
    useBackupStore.setState({ restoring: false, chosen: null });
    toast.error(errorText(reply?.error ?? '', te('restoreFailed')), { duration: 8000 });
  }

  const close = () => { if (!restoring) useBackupStore.setState({ chosen: null }); };

  return (
    <Modal open={chosen !== null} onClose={close} title={t('confirmTitle')} className="max-w-md">
      <div className="space-y-4">
        <p className="text-sm">{t('confirmText', { file: chosen ?? '' })}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={close} disabled={restoring}>{t('cancel')}</Button>
          <Button variant="destructive" onClick={restore} disabled={restoring}>
            {restoring ? ts('restoring') : t('confirm')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
