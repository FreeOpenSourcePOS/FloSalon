# Releasing FloSalon

## GitHub release

1. On a branch, set the version with `npm version X.Y.Z --no-git-tag-version` in the root and in `frontend/`, and write `docs/releases/X.Y.Z.md`. That file becomes the release text.
2. Open a pull request. [release.yml](../.github/workflows/release.yml) builds the installers on Windows, macOS and Linux and starts each app. The Mac build there is not signed by Apple.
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

No store has a FloSalon listing yet, and the release workflow does not submit to any.

### Mac App Store

1. Register the app ID `com.flosalon.desktop` in the Apple developer account, with the app group `BKDY677XJA.com.flosalon.desktop`.
2. Create the app in App Store Connect with that ID, a privacy policy address, screenshots and a description.
3. Download a Mac App Store provisioning profile to `build/flosalon.provisionprofile`. Git ignores it.
4. Run `npm run build:mas` on a Mac with the 3rd Party Mac Developer certificates, and upload the `.pkg` from `release/` with Transporter.

This build has no in-app updates and prints to network printers only. It has not been built or tested yet.

### Microsoft Store and Snap Store

Neither package is set up. The Microsoft Store needs a reserved name in Partner Center, whose identity and publisher values go in the `appx` section of `package.json`. The Snap Store needs the name `flosalon` registered and a `snap` target.
