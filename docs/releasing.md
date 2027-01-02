# Releasing FloSalon

## GitHub release

1. On a branch, set the version with `npm version X.Y.Z --no-git-tag-version` in the root and in `frontend/`, and write `docs/releases/X.Y.Z.md`. That file becomes the release text.
2. Open a pull request. [release.yml](../.github/workflows/release.yml) builds the installers on Windows, macOS and Linux and starts each app. The Mac build there is not signed by Apple. **Run workflow** on the same workflow builds any branch without publishing.
3. After the merge, tag `main`: `git tag vX.Y.Z && git push origin vX.Y.Z`. The same workflow signs and notarizes the Mac build, if the Apple secrets below are set, and puts everything in a **draft** release.
4. Try the installers from the draft, then publish it. Installed apps look for updates in the latest published release.

The signed Mac build needs five repository secrets, the same ones FloCafe uses:

| Secret | Value |
| --- | --- |
| `MAC_CERTS` | Developer ID Application certificate with its key (`.p12`), base64 |
| `MAC_CERTS_PASSWORD` | Password of that file |
| `APPLE_API_KEY` | App Store Connect API key (`.p8`), base64 |
| `APPLE_API_KEY_ID` | Its key ID |
| `APPLE_API_ISSUER` | Its issuer ID |

If any of them is missing, the Mac job of a tag shows a warning and builds no Mac installers. The draft then has the Windows and Linux files, and its text says that the Mac installers follow later. After adding the secrets, release the next version to add a Mac build.

## Stores

Both stores have a FloSalon draft, and no workflow submits to any. Listing text is in [store-listing.md](store-listing.md). Store builds have no in-app updates, because the store updates them.

### Mac App Store

1. Register the app ID `com.flosalon.desktop` in the Apple developer account, with the app group `BKDY677XJA.com.flosalon.desktop`.
2. Create the app in App Store Connect with that ID, a privacy policy address, a support address, screenshots and a description.
3. Download a Mac App Store provisioning profile to `build/flosalon.provisionprofile`. Git ignores it. The build makes the file readable to all, as the App Store requires.
4. Run `npm run build:mas` on a Mac with the Apple Distribution (or 3rd Party Mac Developer Application) and 3rd Party Mac Developer Installer certificates, and upload the `.pkg` from `release/` with Transporter.

To try the sandboxed app on your own Mac, download a development profile to `build/flosalon-dev.provisionprofile` and run `npm run build:mas-dev` with an Apple Development certificate.

Each upload needs a version or build number that App Store Connect has not seen; set `build.mas.bundleVersion` to upload the same version again. `package.json` declares that the app uses no non-exempt encryption; confirm that this holds for the encrypted phone reports before the first submission.

This build prints to network printers, and to system printers through the CUPS socket, because the sandbox cannot run `lp`. Version 1.0.0 was built on 2 January 2027, and a copy signed for development ran in the sandbox: setup, sales, export and backup. Printing from it has not been tried. The profile and both certificates expire on 23 April 2027.

### Microsoft Store

1. Reserve the name `FloSalon` in Partner Center. If you reserve another name, set it as `build.appx.displayName` in `package.json`.
2. Copy the three values from the app's **Product identity** page into repository variables (Settings, Secrets and variables, Actions, Variables). They are not secrets.

| Variable | Partner Center value |
| --- | --- |
| `APPX_IDENTITY_NAME` | Package/Identity/Name |
| `APPX_PUBLISHER` | Package/Identity/Publisher, starting with `CN=` |
| `APPX_PUBLISHER_DISPLAY_NAME` | Package/Properties/PublisherDisplayName |

3. Run the [Microsoft Store package](../.github/workflows/store-windows.yml) workflow by hand, download its `microsoft-store-x64` and `microsoft-store-arm64` artifacts and upload both `.appx` files in one submission; the store gives each computer the right one. The packages are not signed; the store signs them.

The store refuses a version that starts with 0, so the first submission needs version 1.0.0 or later.

To build on a Windows computer instead, set the same three environment variables and run `npm run build:appx` (on an ARM64 computer, `npm run build:appx -- arm64`) with npm's `script-shell` set to Git Bash.

Windows removes a store app's data when the app is uninstalled, so tell users to back up first. The store package has not been installed or tested yet.

Start menu images are in `build/appx`; `npm run icons` makes them from `assets/logo.svg`.

### Snap Store

Not set up. It needs the name `flosalon` registered and a `snap` target.
