/** "Allow other devices on this network": off until the owner turns it on. */
import { getSettingValue, onDatabaseReplaced, upsertSettings } from '../db';

/** An internal setting key, so the generic settings API, exports and imports never touch it. */
export const NETWORK_ACCESS_SETTING = 'network_access';

export const isNetworkAccessOn = (): boolean => getSettingValue(NETWORK_ACCESS_SETTING) === '1';

type Listener = (enabled: boolean) => unknown;
const listeners = new Set<Listener>();

/** Runs `listener` whenever the choice may have changed: the server rebinds, mDNS starts or stops. */
export function onNetworkAccessChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

async function notify(): Promise<void> {
  for (const listener of listeners) await listener(isNetworkAccessOn());
}

/** Saves the choice and applies it. When it cannot be applied, the old choice is kept. */
export async function setNetworkAccess(enabled: boolean): Promise<void> {
  const before = isNetworkAccessOn();
  upsertSettings({ [NETWORK_ACCESS_SETTING]: enabled ? '1' : '0' });
  try {
    await notify();
  } catch (error) {
    upsertSettings({ [NETWORK_ACCESS_SETTING]: before ? '1' : '0' });
    await notify().catch(() => {});
    throw error;
  }
}

// A restore keeps this computer's choice (restoreBackup); listeners only catch up.
onDatabaseReplaced(() => { notify().catch((error) => console.error('[Server] Could not apply network access:', error)); });
