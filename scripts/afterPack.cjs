/** Run by electron-builder after the app is packaged and before it is signed. */
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function afterPack({ electronPlatformName, packager }) {
  if (electronPlatformName !== 'mas') return;
  // Signing copies the profile into the app with its mode; the App Store rejects owner-only files (90255).
  for (const options of [packager.config.mas, packager.config.masDev]) {
    if (!options?.provisioningProfile) continue;
    const profile = path.resolve(packager.projectDir, options.provisioningProfile);
    if (fs.existsSync(profile)) fs.chmodSync(profile, 0o644);
  }
};
