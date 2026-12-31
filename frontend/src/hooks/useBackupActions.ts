import { useCallback } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useErrorText } from '@/hooks/useApiError';
import { useBackupStore } from '@/store/backup';

export const sessionToken = () => localStorage.getItem('token') ?? '';

/** Saving and restoring in the desktop app, for the File menu and the Settings card. */
export function useBackupActions() {
  const t = useTranslations('backup');
  const errorText = useErrorText();
  const te = useTranslations('errors');

  const save = useCallback(async () => {
    const reply = await window.electronAPI?.backup?.save(sessionToken());
    if (reply?.error) toast.error(errorText(reply.error, te('backupSaveFailed')));
    else if (reply?.path) {
      toast.success(t('saved', { path: reply.path }), { duration: 8000 });
      useBackupStore.setState((state) => ({ made: state.made + 1 }));
    }
  }, [t, te, errorText]);

  /** Asks for a file and checks it; the confirmation in BackupHost does the rest. */
  const chooseRestore = useCallback(async () => {
    const reply = await window.electronAPI?.backup?.choose(sessionToken());
    if (reply?.error) toast.error(errorText(reply.error, te('restoreFailed')), { duration: 8000 });
    else if (reply?.name) useBackupStore.setState({ chosen: reply.name });
  }, [te, errorText]);

  return { save, chooseRestore };
}
