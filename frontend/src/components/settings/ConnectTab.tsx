'use client';

import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { AlertTriangle, Check as CheckIcon, Copy } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { ConnectConnection, ConnectStatus, DeviceInfo } from '@shared/connect-protocol';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import { useConnectStore } from '@/store/connect';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

const STATUS_KEYS = {
  connected: 'statusConnected',
  connecting: 'statusConnecting',
  disconnected: 'statusDisconnected',
  offline_mode: 'statusOfflineMode',
  secure_storage_unavailable: 'statusSecureStorage',
  not_enrolled: 'statusNotEnrolled',
  update_required: 'statusUpdateRequired',
  blocked: 'statusBlocked',
} as const satisfies Partial<Record<ConnectConnection, string>>;

const NEEDS_ATTENTION: ConnectConnection[] = ['update_required', 'blocked', 'secure_storage_unavailable'];

const toMs = (epoch: number) => (epoch < 1e11 ? epoch * 1000 : epoch);

const errorCode = (error: unknown): unknown => (axios.isAxiosError(error) ? error.response?.data?.code : null);

export default function ConnectTab() {
  const t = useTranslations('connect');
  const { date, time } = useFormat();
  const canChangeSettings = useCan('cloud.manage');
  const canPair = useCan('mobile-access.manage');
  const { status, setStatus, refresh } = useConnectStore();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [serverDraft, setServerDraft] = useState<string | null>(null);
  const [serverError, setServerError] = useState(false);
  const serverUrl = serverDraft ?? status?.server_url ?? '';

  const connected = status?.connection === 'connected';
  const pairingOpen = Boolean(status?.pairing);
  const attemptOpen = Boolean(status?.attempt);

  const loadDevices = useCallback(async () => {
    try {
      const { data } = await api.get<{ devices: DeviceInfo[] }>('/connect/devices');
      setDevices(Array.isArray(data.devices) ? data.devices : []);
    } catch {
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A code was used, expired or approved: the list changed, so ask once.
  useEffect(() => {
    if (canPair && connected && !pairingOpen && !attemptOpen) void loadDevices();
  }, [canPair, connected, pairingOpen, attemptOpen, loadDevices]);

  const act = async (work: () => Promise<ConnectStatus | void>, onError?: (e: unknown) => void) => {
    setBusy(true);
    try {
      const next = await work();
      if (next) setStatus(next);
    } catch (error) {
      if (onError) onError(error);
      else toast.error(t('actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (enabled: boolean) =>
    act(
      async () => (await api.put<ConnectStatus>('/connect/enabled', { enabled })).data,
      (e) => toast.error(errorCode(e) === 'secure_storage_unavailable' ? t('statusSecureStorage') : t('actionFailed')),
    );

  const showCode = () => act(async () => (await api.post<ConnectStatus>('/connect/pairing', {})).data);

  const saveServer = async () => {
    const url = serverUrl.trim();
    if (!status || url === status.server_url || !confirm(t('serverConfirm', { url }))) return;
    setServerError(false);
    await act(
      async () => {
        const { data } = await api.put<ConnectStatus>('/connect/server', { url });
        setServerDraft(null);
        setDevices([]);
        return data;
      },
      (e) => {
        if (errorCode(e) === 'invalid_server_url') setServerError(true);
        else toast.error(t('actionFailed'));
      },
    );
  };

  const revoke = async (device: DeviceInfo | null) => {
    if (!confirm(device ? t('revokeOneConfirm', { name: device.name }) : t('revokeAllConfirm'))) return;
    await act(async () => {
      await api.delete(device ? `/connect/devices/${encodeURIComponent(device.device_id)}` : '/connect/devices');
      toast.success(t('revoked'));
      await loadDevices();
    });
  };

  const copyCode = async (code: string) => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const messageKey = status?.enabled ? STATUS_KEYS[status.connection as keyof typeof STATUS_KEYS] : undefined;
  const needsAttention = status ? NEEDS_ATTENTION.includes(status.connection) : false;
  const retryAt = status?.enabled && !connected ? status.retry_at : null;

  return (
    <Card className="max-w-2xl">
      <CardContent className="space-y-5 pt-4">
        <div>
          <h2 className="font-semibold">{t('title')}</h2>
          <p className="text-sm text-[var(--muted-foreground)]">{t('hint')}</p>
        </div>

        <div>
          <Check id="connect_enabled" label={t('enable')} checked={Boolean(status?.enabled)} disabled={!canChangeSettings || busy || !status} onChange={(value) => void toggle(value)} />
          <p className="mt-1 text-xs text-[var(--muted-foreground)]">{t('enableHint')}</p>
          {!canChangeSettings && <p className="mt-1 text-xs text-[var(--muted-foreground)]">{t('ownerOnly')}</p>}
        </div>

        {messageKey && (
          <div role="status" className="flex items-start gap-2 rounded-md border border-[var(--border)] px-3 py-2 text-sm">
            {needsAttention && <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[var(--destructive)]" />}
            <div>
              <p>{t(messageKey)}</p>
              {retryAt && <p className="text-xs text-[var(--muted-foreground)]">{t('nextAttempt', { time: time(toMs(retryAt)) })}</p>}
            </div>
          </div>
        )}

        {canPair && connected && (
          <div className="space-y-4 border-t border-[var(--border)] pt-4">
            <h3 className="text-sm font-medium">{t('pairTitle')}</h3>
            {status?.pairing && (
              <div className="flex flex-col items-start gap-4 sm:flex-row">
                {status.pairing.qr_data_url && (
                  // eslint-disable-next-line @next/next/no-img-element -- a data: URL, nothing to optimise
                  <img src={status.pairing.qr_data_url} alt={t('pairScan')} className="h-40 w-40 rounded-md border border-[var(--border)] bg-white" />
                )}
                <div className="space-y-2">
                  <p className="text-sm">{t('pairScan')}</p>
                  <p className="text-xs text-[var(--muted-foreground)]">{t('pairOrCode')}</p>
                  <div className="flex items-center gap-2">
                    <span dir="ltr" className="rounded-md border border-[var(--border)] bg-[var(--muted)] px-3 py-2 font-mono text-2xl font-bold tracking-[0.25em]">{status.pairing.code}</span>
                    <Button variant="outline" size="icon" onClick={() => void copyCode(status.pairing!.code)} title={t('copyCode')} aria-label={t('copyCode')}>
                      {copied ? <CheckIcon size={16} /> : <Copy size={16} />}
                    </Button>
                  </div>
                  <p className="text-xs text-[var(--muted-foreground)]">{t('pairExpires', { time: time(toMs(status.pairing.expires_at)) })}</p>
                </div>
              </div>
            )}
            <Button variant={status?.pairing ? 'outline' : 'default'} onClick={() => void showCode()} disabled={busy}>{t('pairStart')}</Button>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-medium">{t('devicesTitle')}</h3>
                {devices.length > 0 && <Button variant="outline" size="sm" disabled={busy} onClick={() => void revoke(null)}>{t('revokeAll')}</Button>}
              </div>
              {devices.length === 0 && <p className="text-sm text-[var(--muted-foreground)]">{t('devicesNone')}</p>}
              {devices.map((device) => (
                <div key={device.device_id} className="flex items-center justify-between gap-3 rounded-md border border-[var(--border)] px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{device.name}{device.platform ? ` · ${device.platform}` : ''}</p>
                    <p className="text-xs text-[var(--muted-foreground)]">
                      {t('pairedOn', { date: date(toMs(device.created_at)) })}
                      {device.last_used_day ? ` · ${t('lastUsed', { date: date(device.last_used_day) })}` : ''}
                    </p>
                  </div>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => void revoke(device)}>{t('revoke')}</Button>
                </div>
              ))}
            </div>
          </div>
        )}

        {canChangeSettings && (
          <details className="border-t border-[var(--border)] pt-4">
            <summary className="cursor-pointer text-sm font-medium">{t('advanced')}</summary>
            <div className="mt-3 space-y-2">
              <Field label={t('serverUrl')} htmlFor="connect_server" hint={t('serverHint')}>
                <div className="flex gap-2">
                  <Input id="connect_server" dir="ltr" inputMode="url" autoComplete="off" spellCheck={false} value={serverUrl} onChange={(e) => { setServerError(false); setServerDraft(e.target.value); }} />
                  <Button variant="outline" disabled={busy || !status || serverUrl.trim() === status.server_url} onClick={() => void saveServer()}>{t('serverSave')}</Button>
                </div>
              </Field>
              {serverError && <p className="text-xs text-[var(--destructive)]">{t('serverInvalid')}</p>}
              <p className="text-xs">{t('serverWarning')}</p>
            </div>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
