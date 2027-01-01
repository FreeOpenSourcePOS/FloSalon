/** What the settings page can do with FloConnect: turn it on or off, choose the server, pair and revoke phones. */
import {
  normalizeServerUrl,
  type ConnectStatus,
  type DeviceInfo,
} from '../../../shared/connect-protocol';
import { withTxn } from '../../db';
import { audit } from '../audit';
import { assertOnlineAllowed } from '../offline-mode';
import { PairingError } from './pairing';
import { ConnectError, connectConnector } from './connector';
import { EnrollError, clearEnrollFailure, enrollNow, forgetEnrollment } from './enroll';
import { secureStorageAvailable } from './credential';
import {
  clearConnectEnrollment,
  readConnectSettings,
  setConnectEnabled,
  setConnectServerUrl,
  writeConnectStop,
} from './settings';

export { ConnectError } from './connector';

const ENROLL_STATUS: Record<EnrollError['code'], number> = {
  offline_mode: 409,
  not_enabled: 409,
  invalid_server_url: 400,
  secure_storage_unavailable: 409,
  unreachable: 502,
  update_required: 426,
  enrol_capped: 503,
  rate_limited: 429,
  enroll_failed: 502,
};

/** Maps the errors of this feature to one shape for the routes. */
export function toConnectError(error: unknown): ConnectError | null {
  if (error instanceof ConnectError) return error;
  if (error instanceof PairingError)
    return new ConnectError(error.code, error.status, error.message);
  if (error instanceof EnrollError) {
    return new ConnectError(error.code, ENROLL_STATUS[error.code], error.message);
  }
  return null;
}

function requireOnline(): void {
  try {
    assertOnlineAllowed('FloConnect');
  } catch {
    throw new ConnectError('offline_mode', 409, 'Offline mode is on');
  }
}

export function connectStatus(): ConnectStatus {
  return connectConnector.status();
}

/** Turning it on enrols the store at the chosen server; the connector keeps retrying if that fails. */
export async function setConnectEnabledFlag(enabled: unknown): Promise<ConnectStatus> {
  if (typeof enabled !== 'boolean') {
    throw new ConnectError('bad_request', 400, 'enabled must be a boolean');
  }
  const before = readConnectSettings().enabled;
  if (enabled) {
    requireOnline();
    if (!secureStorageAvailable()) {
      throw new ConnectError(
        'secure_storage_unavailable',
        409,
        'This computer has no secure storage for the FloConnect credential',
      );
    }
  }
  if (before !== enabled) {
    withTxn(() => {
      setConnectEnabled(enabled);
      writeConnectStop(null);
    });
  }
  clearEnrollFailure();
  connectConnector.settingsChanged();
  if (enabled) await enrollNow().catch(() => undefined);
  connectConnector.settingsChanged();
  return connectStatus();
}

/** Recorded after the server has answered: no transaction can wait for it. */
const logPhone = (userId: string, action: 'phone.paired' | 'phone.revoked', after: Record<string, unknown>) =>
  audit({ userId, action, entity: 'phone', after });

/** A credential belongs to the server that minted it, so a new server means a new store and re-paired phones. */
export async function setConnectServer(input: unknown, userId: string): Promise<ConnectStatus> {
  const parsed = normalizeServerUrl(typeof input === 'string' ? input : '');
  if (!parsed.ok) {
    throw new ConnectError(
      'invalid_server_url',
      400,
      `The server address is not valid (${parsed.reason})`,
    );
  }
  const before = readConnectSettings();
  if (parsed.origin === before.serverUrl) return connectStatus();
  if (before.enabled) requireOnline();
  withTxn(() => {
    // The phones were paired with the server left behind.
    if (before.storeId) logPhone(userId, 'phone.revoked', { all: true });
    clearConnectEnrollment();
    setConnectServerUrl(parsed.origin);
  });
  forgetEnrollment();
  connectConnector.settingsChanged();
  if (before.enabled) {
    await enrollNow().catch(() => undefined);
    connectConnector.settingsChanged();
  }
  return connectStatus();
}

export async function openConnectPairing(revokeAll: unknown, userId: string) {
  const pairing = await connectConnector.openPairing(revokeAll === true);
  if (revokeAll === true) logPhone(userId, 'phone.revoked', { all: true });
  return pairing;
}

export async function decideConnectPairing(
  attemptId: unknown,
  approve: unknown,
  userId: string,
): Promise<ConnectStatus> {
  if (typeof attemptId !== 'string' || typeof approve !== 'boolean') {
    throw new ConnectError('bad_request', 400, 'attempt_id and approve are required');
  }
  const attempt = connectStatus().attempt;
  await connectConnector.decide(attemptId, approve);
  if (approve) logPhone(userId, 'phone.paired', { name: attempt?.device_name });
  return connectStatus();
}

export function listConnectDevices(): Promise<DeviceInfo[]> {
  return connectConnector.listDevices();
}

export async function revokeConnectDevice(input: {
  deviceId?: unknown;
  all?: unknown;
}, userId: string): Promise<{ revoked: number }> {
  if (input.all === true) {
    const revoked = await connectConnector.revokeDevice({ all: true });
    logPhone(userId, 'phone.revoked', { all: true });
    return { revoked };
  }
  if (typeof input.deviceId !== 'string') {
    throw new ConnectError('bad_request', 400, 'device_id is required');
  }
  const known = await connectConnector.listDevices().catch(() => []);
  const revoked = await connectConnector.revokeDevice({ deviceId: input.deviceId });
  logPhone(userId, 'phone.revoked', { name: known.find((device) => device.device_id === input.deviceId)?.name });
  return { revoked };
}
