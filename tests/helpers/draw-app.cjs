// Runs in real Electron, without a visible window: electron draw-app.cjs <jobs.json> <results.json>
// Each job is what drawLines takes; its result is the ESC/POS data, or the error.
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const [jobsFile, resultsFile] = process.argv.slice(-2);
app.setPath('userData', path.join(path.dirname(jobsFile), 'user-data')); // never the real app's data
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  app.dock?.hide();
  const { drawLines } = require('../../dist/main/printers/raster-renderer');
  const { encodeRaster } = require('../../dist/main/printers/raster');
  const { buildEscPos } = require('../../dist/main/printers/escpos');
  const results = [];
  for (const { lines, width, language, rtl } of JSON.parse(fs.readFileSync(jobsFile, 'utf8'))) {
    try {
      const image = encodeRaster(await drawLines({ lines, width, language, rtl }));
      results.push({ data: buildEscPos([], { columns: 32, latin: false, cut: 'partial', openDrawer: true }, image).toString('base64') });
    } catch (error) {
      results.push({ error: String(error) });
    }
  }
  fs.writeFileSync(resultsFile, JSON.stringify(results));
}).catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => app.exit(process.exitCode));
