import { BrowserWindow } from 'electron';
import type { Bitmap } from './raster';
import { drawReceipt, type DrawJob } from './raster-page';

const TIMEOUT_MS = 5000;
/** For the first drawing of a window: starting Chromium and its fonts takes seconds on a slow or busy computer. */
const FIRST_TIMEOUT_MS = 15_000;
const IDLE_MS = 5 * 60_000;

let surface: Promise<BrowserWindow> | null = null;
let idle: NodeJS.Timeout | undefined;

/** A hidden, empty window that can neither navigate nor reach Node. It is only used to draw. */
async function openSurface(): Promise<BrowserWindow> {
  const window = new BrowserWindow({
    show: false,
    width: 100,
    height: 100,
    skipTaskbar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  try {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    await window.loadURL('about:blank');
    return window;
  } catch (error) {
    window.destroy();
    throw error;
  }
}

function closeSurface(): void {
  clearTimeout(idle);
  surface?.then((window) => { if (!window.isDestroyed()) window.destroy(); }).catch(() => undefined);
  surface = null;
}

let last: Promise<unknown> = Promise.resolve();

/** Draws lines to a picture. Rejects when there is no Chromium, a letter has no font, or it takes too long. */
export function drawLines(job: DrawJob): Promise<Bitmap> {
  // One at a time, because a failed drawing closes the shared window.
  const result = last.then(() => draw(job));
  last = result.catch(() => undefined);
  return result;
}

async function draw(job: DrawJob): Promise<Bitmap> {
  clearTimeout(idle);
  let timer: NodeJS.Timeout | undefined;
  try {
    if (surface && (await surface).isDestroyed()) surface = null;
    const limit = surface ? TIMEOUT_MS : FIRST_TIMEOUT_MS;
    const drawn = await Promise.race([
      (async () => {
        surface ??= openSurface();
        const window = await surface;
        // Electron hides the reason of an error thrown in the page, so it comes back as a result.
        return window.webContents.executeJavaScript(
          `(() => { try { return (${drawReceipt.toString()})(${JSON.stringify(job)}); } catch (error) { return { error: String(error) }; } })()`,
        );
      })(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Drawing the receipt took too long')), limit);
      }),
    ]);
    if (drawn?.error) throw new Error(drawn.error);
    if (drawn?.width !== job.width || !Number.isInteger(drawn.height) || typeof drawn.data !== 'string') {
      throw new Error('The receipt image is damaged');
    }
    idle = setTimeout(closeSurface, IDLE_MS);
    idle.unref();
    return { width: drawn.width, height: drawn.height, data: Buffer.from(drawn.data, 'base64') };
  } catch (error) {
    closeSurface(); // the next receipt starts with a fresh window
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
