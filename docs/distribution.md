# Distribution

Counterphase is distributed by **direct download, not the Mac App Store, plus Homebrew**, from its own website, [counterphase.app](https://counterphase.app).

- Download: [counterphase.app/download](https://counterphase.app/download) (a signed, notarised `.dmg`).
- Homebrew: `brew tap counterphase-app/tap && brew install --cask counterphase` ([counterphase-app/homebrew-tap](https://github.com/counterphase-app/homebrew-tap)).
- Updates: Sparkle, once a day, from the website's appcast.

## What this means

| Area | Plan |
|---|---|
| Signing | Developer ID Application certificate (team J5JYPLBT6Z), hardened runtime, notarised with `notarytool`, stapled. The maintainer creates the Developer ID certificate once in Xcode (Settings → Accounts → Manage Certificates); only Apple Development exists on the MacBook today. |
| Packaging | Signed, notarised `.dmg` (drag to Applications) and `.zip` for Homebrew and updates. |
| Updates | Sparkle 2 (2.10.1, pinned) with an EdDSA-signed appcast served from the website. The private EdDSA key lives in the login Keychain with an offline backup in a password manager, never in Git. See **Updates** below. |
| Downloads | The zip and dmg are served from the website under `/downloads/` (`RELEASE_HOST=site`, the default); `/download` always points at the newest dmg. Releases are built by the maintainer from a separate repository that keeps the build counter. |
| Homebrew | The `counterphase-app` organisation's tap (`counterphase-app/homebrew-tap`): `brew tap counterphase-app/tap` then `brew install --cask counterphase` (8 December 2026), updated by the release script. Submit to the official `homebrew/cask` once the project meets its notability rules (it checks the project's popularity on GitHub). |
| Sandbox | Not required outside the App Store. Keep it on for now as good security practice; revisit if a feature needs it off. |
| Private APIs | Allowed technically (no App Store review). Use only as optional fast paths behind a capability check with a public-API fallback, e.g. EventKit RSVP. |

## Website

- Hosting: a static site on **Netlify**. Source in this repository under `site/`, plain HTML and CSS, no build step.
- Pages: one home page (what it is, screenshots, download), privacy policy, changelog and the Sparkle appcast. There are no help pages; the app explains itself on hover, and Help → Report a Problem… emails hello@counterphase.app.

The beta site has no build step. Edit the HTML in `site/` directly. The app links to no page on the site (the `/docs/` help links were removed on 4 December 2026); only `/appcast.xml` and the release files matter to it. Preview from the repository root with `python3 -m http.server --bind 127.0.0.1 --directory site 8000`.

The light screenshots in `site/img/` (`brief`, `mail`, `feeds`, `podcast`, `reading`, `agents`, `agenda` at 2000 × 1345 and `settings` at 2000 × 1407, WebP) come from synthetic fixtures through `SiteSnapshotTests`. Run **`scripts/site-screenshots.sh`** (8 December 2026): it runs the suite with `COUNTERPHASE_SITE_SNAPSHOTS` set to a temporary folder, which draws each page as a 1320 × 888 window with a title bar at 2x (Settings as a 1080 × 760 window), then scales each to 2000 wide and writes WebP with `cwebp` (needs `webp` and `imagemagick` from Homebrew). ImageRenderer centres a scroll view's content when it overflows, so the test draws each page tall and cuts the window from it. AppKit-backed menus draw as yellow placeholders in an image render, so views hide them when `apStaticRendering` is set. Look at every image before committing.

## Releasing (scripts/release.sh, 3 December 2026)

One-time setup on the Mac that releases:

1. **Developer ID Application certificate** for team J5JYPLBT6Z: Xcode → Settings → Accounts → (Apple ID) → Manage Certificates → + → Developer ID Application (needs the Account Holder role). Check with `security find-identity -v -p codesigning`.
2. **Notary credentials** in the keychain profile `counterphase-notary`, using an app-specific password from account.apple.com:
   `xcrun notarytool store-credentials counterphase-notary --apple-id "<Apple ID email>" --team-id J5JYPLBT6Z` (it then asks for the app-specific password, so it never lands in shell history)

3. **Sparkle key** in the login Keychain and its public half in `Config/Sparkle.xcconfig`: `make sparkle-keys` (see **Updates**).

Then each release is one command from a clean `main`: **`make release`** (`scripts/release.sh`). `make release-dry-run` (`--dry-run`) runs every step the current identity allows, skips notarisation and stapling, and lists what is missing.

What the script does, in order: checks the tools (and builds `counterphase-release`, the Swift helper in Packages/ToplineKit), a clean tree, the Developer ID identity and the notary profile (stops with instructions if either is missing); reads the version from `VERSION` and sets the build number to the commit count of `HEAD` (override with `BUILD_NUMBER=…`); checks CHANGELOG.md has a section for the version; checks the Sparkle setup (feed address, public key set, the Keychain's private key present and matching it); archives Release for arm64 **unsigned**, passing the version and build; checks the Info.plist carries them, the feed, the public key and `SUEnableInstallerLauncherService`; checks the executable is arm64 only and stripped, and that no model files (GLiNER, the built-in LLM, tokenizers) or files over 40 MB are bundled; signs inside-out with the hardened runtime, a secure timestamp and `CounterphaseApp/Counterphase.entitlements` (with `$(PRODUCT_BUNDLE_IDENTIFIER)` expanded, as Xcode does; Sparkle's Autoupdate, Updater.app and XPC services included, the Downloader service keeping its own entitlements); verifies the signature, the timestamp, the team, the sandbox, the absence of `get-task-allow`, that each Info.plist privacy string has its entitlement, that no hardened-runtime exceptions are set, and Sparkle's mach-lookup exceptions; notarises the zipped app and staples it; zips the stapled app and signs the zip with Sparkle's `sign_update` (key from the Keychain), then verifies that signature; builds a drag-to-Applications `.dmg` with `hdiutil`, signs, notarises and staples it; checks Gatekeeper with `spctl` (app: `-t exec`; dmg: `-t open --context context:primary-signature`); writes the dSYMs zip and SHA-256 sums; adds the release to `site/appcast.xml` and points the site's `/download` at the new dmg (`site/_redirects`); stages the zip and dmg in `site/downloads/` (host `site`); and, only with `PUBLISH=1`, uploads and checks the live feed (see **Publishing**).

Output in `dist/` (ignored by Git): `Counterphase-<version>.dmg`, `Counterphase-<version>.zip` (for Homebrew and Sparkle), `Counterphase-<version>-dSYMs.zip` (keep privately for crash symbolication; never publish), `Counterphase-<version>.sha256` and `Counterphase-<version>-notes.md` (the changelog section, for the GitHub Release). A dry run names them `…-dryrun…`, writes its appcast to `dist/appcast-dryrun.xml` (never `site/`), stages nothing, and uses a placeholder signature when the Sparkle key is not there.

### Versioning (3 December 2026)

- **`VERSION`** (repository root) holds the version people see, `CFBundleShortVersionString`: one to three whole numbers, such as `0.2.0` (Apple allows nothing else). Bump it for a new release and add a `## <version>` section to **CHANGELOG.md**; both are checked by `make release` and by a test.
- **The build number**, `CFBundleVersion`, defaults to the commit count of `HEAD`. Sparkle compares this number (`sparkle:version`), so it must rise with every release. `counterphase-release appcast` refuses a build that is not above every build already in the appcast, or a version older than the newest; the same version again replaces its own item (a redo from a later commit).
- **Build numbers** must rise with every release. Releases are built from the maintainer's repository, whose commit count is the counter; a build from this repository must set `BUILD_NUMBER` above the newest build in `site/appcast.xml`.
- `make counterphase` and `make release` pass both to Xcode. Builds from the Xcode window use the project's `MARKETING_VERSION`, which `CounterphaseReleaseTests` keeps equal to `VERSION` (change both, or the test fails), and build 1. Sandbox and hardened runtime are compatible: the sandbox entitlements already cover Calendars, Reminders, Location and Apple Events, which the hardened runtime also requires, and MLX needs no JIT exception (its Metal kernels are GPU code).

Keychain: Developer ID builds carry the same team (J5JYPLBT6Z) and bundle ID as development builds, so they read the same data-protection keychain items.

## Updates (Sparkle 2, 3 December 2026)

**In the app.** Sparkle 2.10.1 (Swift Package, exact version) is linked by the app target only (`CounterphaseApp/SoftwareUpdater.swift` is the one file that imports it); Settings and the menu use `SoftwareUpdates` in CounterphaseUI, so ToplineKit and its tests never link Sparkle.

- Settings → **General** (a new first pane): "Check for updates automatically" (on by default, once a day: `SUEnableAutomaticChecks`, `SUScheduledCheckInterval` 86400), "Download and install automatically" (off by default; it needs the daily check, so turning one on or off carries the other), Check Now, when it last looked, and the version and build. Sparkle keeps the choices in the app's own defaults.
- **Check for Updates…** in the Counterphase menu, under About, greyed while a check is running.
- **Release builds only.** Debug builds never start Sparkle; nor does a build with an empty `SUPublicEDKey` or a feed that is not https (Sparkle would show an error at launch and refuse every update). Settings → General then says why.
- **Sandbox** (Sparkle's sandboxing guide): `SUEnableInstallerLauncherService` in `Config/Counterphase-Info.plist`, and `com.apple.security.temporary-exception.mach-lookup.global-name` for `$(PRODUCT_BUNDLE_IDENTIFIER)-spks` and `-spki` in the entitlements. The Downloader XPC service is not needed, since the app has `network.client`. `SUVerifyUpdateBeforeExtraction` checks the EdDSA signature before the archive is unpacked.
- **Settings**: `Config/Sparkle.xcconfig` holds `SPARKLE_FEED_URL` (**the one setting to change when the domain is decided**; now `https://counterphase.app/appcast.xml`, a placeholder: before the domain exists, use the `*.netlify.app` address) and `SPARKLE_PUBLIC_ED_KEY`. The release script derives the site's address (downloads, `/download`) from the feed's folder. `Config/Counterphase-Info.plist` carries both into the app (Xcode merges it with the generated Info.plist).

**The key.** `make sparkle-keys` (`scripts/sparkle-keys.sh`) finds Sparkle's `generate_keys` in the resolved package, makes an EdDSA key in the login Keychain if there is none (macOS may ask to allow access), prints only the public key and writes it to `SPARKLE_PUBLIC_ED_KEY`. Commit `Config/Sparkle.xcconfig`; the public key is not a secret. One key serves every release for good: **an app signed with one public key only accepts updates signed with its private key**, so losing it strands every installed copy on its version.

**Back up the private key** (the maintainer, by hand, once, right after `make sparkle-keys`; no script does this):

1. `KEYDIR=$(mktemp -d)` then `"$(find .build -path '*Sparkle/bin/generate_keys' | head -1)" -x "$KEYDIR/sparkle-private-key"` (exports the private key to a new file in a private temporary folder; it asks to allow Keychain access).
2. In your password manager, add a secure note "Counterphase Sparkle EdDSA private key" with the file's one line as its content (or as an attachment), plus the public key and the date, in the same vault as the Developer ID notes.
3. `rm -P "$KEYDIR/sparkle-private-key" && rmdir "$KEYDIR"` (overwrite, then delete; `shred` is not on macOS by default) and check it is gone.
4. On another Mac, restore with `generate_keys -f <file>` from a file made the same way, then remove that file the same way.

**Release hosts.** `RELEASE_HOST=site` (default, for the private beta while the source repo is private): the enclosure is `<site>/downloads/Counterphase-<version>.zip`, and the zip and dmg are copied to `site/downloads/` (ignored by Git) to deploy with the site. `RELEASE_HOST=github` (once the repo is public): the enclosure is `https://github.com/<RELEASE_REPO>/releases/download/v<version>/Counterphase-<version>.zip` (`RELEASE_REPO`, default `mpuricelli/counterphase`). Either way the appcast itself is on the website. `site/_headers` keeps the appcast's cache to 5 minutes and marks release files immutable. Netlify's limits on large deploy files are not checked here: look at the first publish of a ~50 MB zip.

### Publishing

**Nothing is uploaded or deployed unless `PUBLISH=1`** (and never in a dry run). By default `make release` stages files and prints the commands that publish them. With `PUBLISH=1 NETLIFY_SITE=<site name or ID> make release`:

1. Host `github`: refuses if a Release `v<version>` already exists (never replaced), then `gh release create v<version>` with the dmg, the zip and the changelog section.
2. `netlify deploy --dir site --prod --site $NETLIFY_SITE`: the appcast after the files it points at (host `site` uploads both in the same deploy).
3. Checks the live result: the feed at `SPARKLE_FEED_URL` lists the new build, and the zip's address serves the zip at its full length. It stops if not; a success is never reported from an exit status alone.

Then commit `site/appcast.xml` and `site/_redirects` (the release leaves them changed; `site/downloads/` stays out of Git).

`counterphase-release appcast` writes the feed (Sparkle's `generate_appcast` wants a folder of every archive ever shipped, so it is not used): it keeps the items already there (up to 10, newest first), adds the new one with `sparkle:version`, `sparkle:shortVersionString`, `sparkle:minimumSystemVersion` (from the built `LSMinimumSystemVersion`), the release notes as HTML from CHANGELOG.md, and the enclosure with `length` and `sparkle:edSignature` from `sign_update`. Release notes are escaped: only the Markdown listed at the top of CHANGELOG.md becomes HTML, and links must be http(s).

## Release checklist

1. ~~Bump version, build Release, sign with Developer ID.~~ Done by `make release` (bump `VERSION`, add the CHANGELOG section).
2. ~~Notarise and staple; verify with `spctl --assess`.~~ Done by `make release`.
3. ~~Create DMG and ZIP, sign the ZIP for Sparkle, update the appcast.~~ Done by `make release`.
4. ~~Publish the GitHub Release, deploy the site~~ (`PUBLISH=1`), update the Homebrew tap (to do).
5. Before the first Sparkle release: `make sparkle-keys`, back the key up to a password manager, decide the domain (or the `*.netlify.app` address) and set `SPARKLE_FEED_URL`, create the Netlify site. A copy installed before Sparkle was added cannot update itself: beta testers download the first Sparkle build by hand.
