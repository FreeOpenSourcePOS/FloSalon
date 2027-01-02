/**
 * Packages the Microsoft Store appx: `npm run build:appx` for x64, `npm run build:appx -- arm64` for ARM64.
 * Needs Windows on that processor, and the app already built.
 * The identity comes from Partner Center (Product identity) and is read from the environment.
 * `--check` only tests that it is there.
 */
const VARIABLES = {
  identityName: 'APPX_IDENTITY_NAME',
  publisher: 'APPX_PUBLISHER',
  publisherDisplayName: 'APPX_PUBLISHER_DISPLAY_NAME',
};

function fail(message) {
  console.error(`${message}\nSee "Microsoft Store" in docs/releasing.md.`);
  process.exit(1);
}

const appx = Object.fromEntries(Object.entries(VARIABLES).map(([key, name]) => [key, (process.env[name] || '').trim()]));
const missing = Object.keys(VARIABLES).filter((key) => !appx[key]).map((key) => VARIABLES[key]);
if (missing.length) fail(`Cannot build the Microsoft Store package, not set: ${missing.join(', ')}`);
if (!appx.publisher.startsWith('CN=')) fail(`${VARIABLES.publisher} must be the whole publisher value, starting with "CN=".`);

const { version } = require('../package.json');
if (version.startsWith('0.')) {
  const prefix = process.env.GITHUB_ACTIONS ? '::warning::' : 'Warning: ';
  console.warn(`${prefix}The Microsoft Store refuses a package whose version starts with 0 (this one is ${version}).`);
}

const arch = process.argv.slice(2).find((argument) => !argument.startsWith('--')) ?? 'x64';
if (!['x64', 'arm64'].includes(arch)) fail(`Unknown processor "${arch}", use x64 or arm64.`);

if (!process.argv.includes('--check')) {
  const { build, Arch, Platform } = require('electron-builder');
  build({ targets: Platform.WINDOWS.createTarget('appx', Arch[arch]), publish: 'never', config: { appx } })
    .catch((error) => { console.error(error); process.exit(1); });
}
