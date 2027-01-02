/**
 * Starts the packaged app from release/ with an empty profile and checks that it serves its API and interface.
 * `npm run smoke -- x64` starts the Intel app on an Apple silicon Mac, `-- universal` the universal one.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const arch = process.argv[2] ?? process.arch;
const release = path.resolve('release');
const folder = readdirSync(release).find((name) => ({
  darwin: arch === 'x64' ? /^mac$/ : new RegExp(`^mac-${arch}$`), win32: arch === 'arm64' ? /^win-arm64-unpacked$/ : /^win-unpacked$/, linux: /^linux(-arm64)?-unpacked$/,
})[process.platform].test(name));
const program = path.join(release, folder ?? '', { darwin: 'FloSalon.app/Contents/MacOS/FloSalon', win32: 'FloSalon.exe', linux: 'flosalon' }[process.platform]);
if (!existsSync(program)) throw new Error(`Not found: ${program}`);

const profile = mkdtempSync(path.join(os.tmpdir(), 'flosalon-smoke-'));
// A free port, so that no other app can answer in its place.
const port = await new Promise((done, failed) => {
  const probe = createServer().once('error', failed);
  probe.listen(0, () => { const { port: free } = probe.address(); probe.close(() => done(free)); });
});
const app = spawn(program, [`--user-data-dir=${profile}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])], {
  env: { ...process.env, PORT: String(port) },
});
let output = '';
for (const stream of [app.stdout, app.stderr]) stream.on('data', (data) => { output += data; });
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;

let failure = 'The app did not answer in time';
for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((done) => setTimeout(done, 500))) {
  if (app.exitCode !== null) { failure = `The app stopped with code ${app.exitCode}`; break; }
  try {
    const status = await (await fetch(`http://127.0.0.1:${port}/api/auth/setup/status`)).json();
    const page = await fetch(`http://127.0.0.1:${port}/setup/`);
    const html = await page.text();
    failure = status.needsSetup && page.ok && html.includes('/_next/') ? '' : `Unexpected answer: ${JSON.stringify(status)}, ${page.status}`;
    break;
  } catch { /* Not listening yet. */ }
}
app.kill();
await Promise.race([new Promise((done) => app.once('exit', done)), new Promise((done) => setTimeout(done, 8000))]);
if (app.exitCode === null) app.kill('SIGKILL');
try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* Windows may still hold a file. */ }
if (failure) {
  console.error(`${failure}\n${output}`);
  process.exit(1);
}
console.log(`FloSalon ${version} starts on ${process.platform} ${arch}`);
process.exit(0);
