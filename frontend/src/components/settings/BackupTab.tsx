'use client';

import { DatabaseBackup, Download, FolderOpen, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError, useErrorText } from '@/hooks/useApiError';
import { sessionToken, useBackupActions } from '@/hooks/useBackupActions';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { useBackupStore } from '@/store/backup';
import type { BackupStatus } from '@/types/electron';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { Notice } from '@/components/ui/notice';
import { SwitchRow } from '@/components/ui/switch';

export default function BackupTab() {
  const t = useTranslations('settings.tabs');
  const tcl = useTranslations('clients');
  // The settings page is never prerendered with a signed-in owner, so `window` is there.
  const desktop = typeof window !== 'undefined' && !!window.electronAPI?.backup;
  return (
    <Section icon={DatabaseBackup} color="accent" title={t('backup')}>
      <div className="space-y-4 p-5">
        <p className="text-sm text-muted-foreground">{tcl('backupHealth')}</p>
        {desktop ? <DesktopBackup /> : <BrowserBackup />}
      </div>
    </Section>
  );
}

function DesktopBackup() {
  const t = useTranslations('backup');
  const te = useTranslations('errors');
  const errorText = useErrorText();
  const format = useFormat();
  const { save, chooseRestore } = useBackupActions();
  const made = useBackupStore((state) => state.made);
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const take = useCallback((reply: Partial<BackupStatus> & { error?: string }) => {
    if (reply.error) toast.error(errorText(reply.error, te('backupSaveFailed')));
    else setStatus(reply as BackupStatus);
  }, [errorText, te]);

  useEffect(() => {
    void window.electronAPI?.backup?.status(sessionToken()).then(take);
  }, [made, take]);

  async function run(task: () => Promise<unknown>) {
    setBusy(true);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  }

  async function openFolder() {
    const reply = await window.electronAPI?.backup?.openFolder(sessionToken());
    if (reply?.error) toast.error(errorText(reply.error, te('backupOpenFailed')));
  }

  return (
    <>
      <p className="text-sm font-medium">{status?.lastSavedAt ? t('lastSaved', { date: format.dateTime(status.lastSavedAt) }) : t('never')}</p>
      <p className="text-sm text-muted-foreground">{t('offDisk')}</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => run(save)} disabled={busy}><Download aria-hidden="true" className="size-4" />{t('now')}</Button>
        <Button variant="outline" onClick={() => run(chooseRestore)} disabled={busy}><Upload aria-hidden="true" className="size-4" />{t('restore')}</Button>
      </div>
      {status && (
        <div className="space-y-3 border-t border-border pt-4">
          <SwitchRow id="auto_backup" label={t('auto')} hint={t('autoHint')} checked={status.autoEnabled} disabled={busy}
            onChange={(enabled) => run(async () => { const reply = await window.electronAPI?.backup?.setAuto(sessionToken(), enabled); if (reply) take(reply); })} />
          {status.autoError && <Notice role="status"><span className="min-w-0 break-words">{t('autoFailed', { reason: status.autoError })}</span></Notice>}
          <p className="text-sm">{status.lastAutoAt ? t('lastAuto', { date: format.dateTime(status.lastAutoAt) }) : t('noAuto')}</p>
          <Button variant="outline" size="sm" onClick={openFolder}><FolderOpen aria-hidden="true" className="size-4" />{t('openFolder')}</Button>
        </div>
      )}
    </>
  );
}

/** Another device only takes a copy away; restoring is done on the computer that runs FloSalon. */
function BrowserBackup() {
  const t = useTranslations('backup');
  const te = useTranslations('errors');
  const apiError = useApiError();
  const [busy, setBusy] = useState(false);

  async function download() {
    setBusy(true);
    try {
      const res = await api.get('/db/download', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = /filename="([^"]+)"/.exec(String(res.headers['content-disposition']))?.[1] ?? 'flosalon-backup.db';
      link.click();
      // Revoked later: the download starts after the click returns.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      toast.error(apiError(err, te('backupSaveFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="text-sm text-muted-foreground">{t('offDisk')}</p>
      <p className="text-sm text-muted-foreground">{t('downloadNote')}</p>
      <Button onClick={download} disabled={busy}><Download aria-hidden="true" className="size-4" />{t('download')}</Button>
    </>
  );
}
