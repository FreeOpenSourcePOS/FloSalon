import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const createTempFolder = (purpose: string): string => fs.mkdtempSync(path.join(os.tmpdir(), `flosalon-${purpose}-`));

/** Windows refuses to delete a file until its last handle is closed, so this retries. A failure is only logged. */
export async function removeTempFolder(folder: string): Promise<void> {
  try {
    await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch (error) {
    console.warn('[Temp] Could not remove a temporary folder:', error);
  }
}
