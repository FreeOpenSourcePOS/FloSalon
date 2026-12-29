import { createHash } from 'crypto';
import { assertOnlineAllowed, getOfflineModeAbortSignal, isOfflineMode, OfflineModeError } from '../services/offline-mode';

const REPOSITORY_PATH = '/FreeOpenSourcePOS/FloSalon-Plugins/releases/';
export const TAX_PACK_CATALOG_URL = `https://github.com${REPOSITORY_PATH}latest/download/catalog.json`;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_CATALOG_BYTES = 1_000_000;
const MAX_PACK_BYTES = 2_000_000;
const MAX_SIGNATURE_BYTES = 4_096;

export type FetchLike = typeof fetch;

export interface TaxPackCatalogEntry {
  id: string;
  publisher: string;
  country: string;
  version: string;
  downloadUrl: string;
  signatureUrl: string;
  digest: string;
}

export interface TaxPackCatalog {
  schemaVersion: 1;
  packs: TaxPackCatalogEntry[];
}

function trustedDownloadUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.host === 'github.com' && !url.username && !url.password &&
      url.pathname.startsWith(`${REPOSITORY_PATH}download/`);
  } catch {
    return false;
  }
}

function validEntry(value: any): value is TaxPackCatalogEntry {
  return Boolean(value) &&
    typeof value.id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(value.id) &&
    typeof value.publisher === 'string' && value.publisher.length > 0 &&
    typeof value.country === 'string' && /^[A-Z]{2}$/.test(value.country) &&
    typeof value.version === 'string' && /^\d+\.\d+\.\d+$/.test(value.version) &&
    typeof value.digest === 'string' && /^[a-f0-9]{64}$/.test(value.digest) &&
    trustedDownloadUrl(value.downloadUrl) && trustedDownloadUrl(value.signatureUrl);
}

export function parseTaxPackCatalog(value: any): TaxPackCatalog {
  if (value?.schemaVersion !== 1 || !Array.isArray(value.packs) || !value.packs.every(validEntry)) {
    throw new Error('Tax pack catalog is invalid');
  }
  return value;
}

async function fetchText(url: string, maxBytes: number, fetchImpl: FetchLike): Promise<string> {
  const feature = 'Tax pack update';
  assertOnlineAllowed(feature);
  const offline = getOfflineModeAbortSignal();
  try {
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': 'FloSalon' },
      redirect: 'follow',
      signal: AbortSignal.any([offline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}`);
    if (Number(response.headers.get('content-length') || 0) > maxBytes) throw new Error('Download is too large');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxBytes) throw new Error('Download is too large');
    return bytes.toString('utf8');
  } catch (error) {
    if (isOfflineMode() || offline.aborted) throw new OfflineModeError(feature);
    throw error;
  }
}

export async function fetchTaxPackCatalog(fetchImpl: FetchLike): Promise<TaxPackCatalog> {
  return parseTaxPackCatalog(JSON.parse(await fetchText(TAX_PACK_CATALOG_URL, MAX_CATALOG_BYTES, fetchImpl)));
}

/** Checks the digest only; the caller verifies the signature before using the artifact. */
export async function downloadTaxPack(entry: TaxPackCatalogEntry, fetchImpl: FetchLike): Promise<{ artifact: string; signature: string }> {
  const [artifact, signature] = await Promise.all([
    fetchText(entry.downloadUrl, MAX_PACK_BYTES, fetchImpl),
    fetchText(entry.signatureUrl, MAX_SIGNATURE_BYTES, fetchImpl),
  ]);
  if (createHash('sha256').update(artifact, 'utf8').digest('hex') !== entry.digest) {
    throw new Error('Tax pack digest does not match the catalog');
  }
  return { artifact, signature };
}
