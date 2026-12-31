'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { ConnectStatus } from '@shared/connect-protocol';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import { isPairingActive, useConnectStore } from '@/store/connect';
import { Button } from '@/components/ui/button';

const POLL_MS = 2000;

/**
 * Mounted once for the whole signed-in app so a pairing request is seen on any screen.
 * It asks for the status only while a code is shown or a phone is waiting.
 */
export default function ConnectPairingPrompt() {
  const t = useTranslations('connect');
  const allowed = useCan('mobile-access.manage');
  const { status, stale, setStatus, refresh } = useConnectStore();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const polling = allowed && isPairingActive(status);

  useEffect(() => {
    if (!polling) return;
    const id = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(id);
  }, [polling, refresh]);

  const attempt = status?.attempt ?? null;
  if (!allowed || !attempt || dismissed === attempt.attempt_id) return null;

  const decide = async (approve: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const { data } = await api.post<ConnectStatus>('/connect/pairing/decision', { attempt_id: attempt.attempt_id, approve });
      setStatus(data);
    } catch {
      toast.error(t('actionFailed'));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  // No close button or click-away: the request needs an answer. Only a lost connection to the POS lets it be hidden.
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 animate-in fade-in-0">
      <div role="alertdialog" aria-modal="true" aria-labelledby="pairing_title" className="w-full max-w-sm space-y-5 rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-xl duration-200 animate-in zoom-in-95">
        <div>
          <h2 id="pairing_title" className="text-lg font-semibold">{t('requestTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('requestFrom', { name: attempt.device_name, platform: attempt.platform })}</p>
        </div>
        {attempt.sas ? (
          <div className="space-y-2 rounded-xl bg-secondary p-4 text-center">
            <p dir="ltr" className="font-mono text-4xl font-bold tracking-[0.3em]">{attempt.sas}</p>
            <p className="text-sm">{t('requestCompare')}</p>
          </div>
        ) : (
          <p className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 size={16} className="animate-spin" /> {t('requestWaiting')}
          </p>
        )}
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" disabled={busy} onClick={() => void decide(false)}>{t('reject')}</Button>
          <Button className="flex-1" disabled={busy || !attempt.sas} onClick={() => void decide(true)}>{t('approve')}</Button>
        </div>
        {stale && (
          <Button variant="ghost" size="sm" className="w-full" onClick={() => setDismissed(attempt.attempt_id)}>{t('hide')}</Button>
        )}
      </div>
    </div>
  );
}
