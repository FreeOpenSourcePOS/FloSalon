import { getSettingValue } from '../db';

export const OFFLINE_MODE_SETTING = 'offline_mode';

export class OfflineModeError extends Error {
  readonly code = 'offline_mode';
  constructor(feature: string) {
    super(`${feature} is unavailable while Offline mode is on`);
    this.name = 'OfflineModeError';
  }
}

const enabledListeners = new Set<() => void>();
const disabledListeners = new Set<() => void>();
let abortController = new AbortController();

/** True when the owner switched every optional outbound connection off. */
export function isOfflineMode(): boolean {
  try {
    return getSettingValue(OFFLINE_MODE_SETTING) === 'true';
  } catch {
    return false;
  }
}

/** Aborts whenever Offline mode is switched on. */
export function getOfflineModeAbortSignal(): AbortSignal {
  return isOfflineMode()
    ? AbortSignal.abort(new OfflineModeError('Network request'))
    : abortController.signal;
}

export function onOfflineModeEnabled(listener: () => void): () => void {
  enabledListeners.add(listener);
  return () => { enabledListeners.delete(listener); };
}

export function onOfflineModeDisabled(listener: () => void): () => void {
  disabledListeners.add(listener);
  return () => { disabledListeners.delete(listener); };
}

function run(listeners: Set<() => void>): void {
  for (const listener of listeners) {
    try { listener(); } catch (error) { console.error('[OfflineMode] Listener failed:', error); }
  }
}

/** Call after the `offline_mode` setting changes. */
export function notifyOfflineModeChanged(enabled: boolean): void {
  if (enabled) {
    abortController.abort(new OfflineModeError('Network request'));
    abortController = new AbortController();
  }
  run(enabled ? enabledListeners : disabledListeners);
}

export function assertOnlineAllowed(feature: string): void {
  if (isOfflineMode()) throw new OfflineModeError(feature);
}
