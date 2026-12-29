# Packaging the Counterphase server

One signed release holds an archive per platform: the official Node LTS runtime and the files in `web/`. The plugin in `plugin/` fetches it. Nothing here uploads or publishes.

## Try it

```sh
node packaging/rehearse.mjs            # real runtime, throwaway keys, temporary folders, about 10 seconds after the first run
node packaging/rehearse.mjs --service  # also start at login, under a one-time test label
node packaging/try-first-use.mjs       # the first use with a real agent program, in an empty home that cannot reach the keychain
```

The first use with real agents, each in its own empty home folder:

```sh
node packaging/try-first-use.mjs prepare <folder>       # two test versions, a plugin that uses them, a stand-in for the browser
node packaging/try-first-use.mjs serve <folder>         # the download address, on this computer only. Keep it running
node packaging/try-first-use.mjs home <folder> <name>   # an empty home. Prints how to start a shell in it
node packaging/try-first-use.mjs trial <new folder>     # one self-contained folder with install.sh, install.ps1 and README.md
```

The automated tests are in `web/tests/server-packaging.test.mjs`, `web/tests/quiet-setup.test.mjs`, `web/tests/one-step-install.test.mjs` and `web/tests/server-port.test.mjs` and need no network.

## Make a release

```sh
node packaging/build-release.mjs --key <private key file> --out <folder>
```

The version comes from `packaging/VERSION`. The build uses tracked files only, refuses uncommitted changes, and checks Node against the checksum in `plugin/release.conf` and the list on nodejs.org. Raise the version for every release, also when only Node changes.

**For a new Node version**, change `NODE_VERSION` and all five checksums in `plugin/release.conf`. On macOS and Linux that is the `.tar.gz` file, on Windows `win-x64/node.exe`. Check that the Linux build needs no extra system library: the official Node 26 needs `libatomic`, so this uses Node 24 LTS. Verify the PGP signature of `SHASUMS256.txt` by hand when you do. The build does not check that signature.

## What is checked

1. `manifest.json` has an Ed25519 signature (`manifest.json.sig`). Nothing in it is read before the signature is correct.
2. The archive must match the size and SHA-256 in the manifest. It may hold plain files with simple relative names only.
3. The unpacked version must be for this computer, and each file must match its list.
4. The new version must start with an empty data folder before it is kept.
5. On an update, the running server stops, the data is copied, and the new version must start with the real data. If it fails or cannot read a file, the old version and data come back.

The plugin carries its own version as a floor (`MIN_VERSION` in `plugin/release.conf`, set from `packaging/VERSION` at build time). After verifying the signature, `plan`, `install` and `update` refuse any manifest older than that floor, and `update` also refuses any version older than the installed copy. Remaining limit: someone who controls the download address could still hide a newer release (a freeze) until the plugin itself is updated and raises the floor. Manifests have no expiry date because re-signing on a schedule would require routine access to the offline release key.

The floor never applies to going back (`rollback`): it applies only to versions offered from outside (downloads and manifests).

## Where things go

| | macOS | Linux | Windows, in `%LOCALAPPDATA%` |
| --- | --- | --- | --- |
| **Program** | `~/Library/Application Support/Counterphase Program` | `$XDG_DATA_HOME` or `~/.local/share`, then `counterphase-program` | `Counterphase Program` |
| **Data** | `~/Library/Application Support/Counterphase Server` | the same folder, then `counterphase-server` | `Counterphase Server` |
| **Start at login** | `~/Library/LaunchAgents/app.counterphase.server.plist` | `~/.config/systemd/user/app.counterphase.server.service` | not built |

The current and the previous version are kept. The four newest copies of the data are in `backups` inside the data folder. What gives access, such as the key of the iPhone link, is never copied. Uninstalling keeps the data folder. `COUNTERPHASE_INSTALL_DIR`, `COUNTERPHASE_DATA_DIR`, `COUNTERPHASE_SERVICE_LABEL` and `COUNTERPHASE_PORT` are for tests.

On Linux, a user service stops when the user logs out, unless an administrator enables lingering for that user.

## Going live

1. Create the release key on a trusted computer: `openssl genpkey -algorithm ed25519`. Keep it outside the repository with an offline backup, and apart from the Mac app's update key.
2. Put the https folder in `RELEASE_URL` and the key from `openssl pkey -pubout -outform DER | base64` in `RELEASE_PUBLIC_KEYS`, in `plugin/release.conf`. To change keys later, ship a release that lists both.
3. Change the source in `.claude-plugin/marketplace.json` and `.agents/plugins/marketplace.json` from `./web` to `./packaging/plugin`, and the name to `counterphase`.
4. Upload the archives first and `manifest.json` with its signature last.

## Signing and other systems, not done

- **macOS:** the Node binary keeps the signature of the Node project. Our own files are scripts and are not signed. Files fetched by the installer get no quarantine mark, so Gatekeeper does not stop them. For a browser download or the Mac app, sign the Node binary with our Developer ID, hardened runtime and the JIT entitlements it needs, then notarise the package. macOS lists the login item by the launcher's name until then.
- **Windows x64:** the archive, `counterphase.ps1`, the `.cmd` launcher and the Windows paths in the installer are written and have never run on Windows. To check there: PowerShell 5.1 without Node, paths with spaces and accents, update while the server runs, and uninstall, which removes the folder from a helper after the installer ends. Our scripts have no Authenticode signature, so SmartScreen or a company policy may stop them. A signed per-user installer needs a certificate. Start at login needs a hidden window, through Task Scheduler or the Run key. The plugin's MCP entry uses `sh`, which Windows has only with Git for Windows.
- **Test on clean Linux and Windows machines:** copy a test release, the public test key and `plugin/` there, serve the release folder on that machine's own `127.0.0.1`, and follow the steps of `rehearse.mjs`. For a machine without Node, the release folder also needs the official Node file under its own name (`node-v<version>-linux-x64.tar.gz` or `node.exe`). `--with-node` in the build adds these. Any small web server works, such as `python3 -m http.server --bind 127.0.0.1`.
- **Linux without glibc**, such as Alpine, is refused. The official Node runtime needs glibc.

## Existing native Mac installations

The native Mac lifecycle commands return one JSON object per
invocation by default. `native-install --yes --events` emits JSON lines
with `downloaded`, `verified` and `installed` events as those steps
finish, followed by the same final result. A verified download has passed
the byte-count, checksum, signature, build and macOS policy checks. `native-status` inspects the app and the
pinned release. The native installer stages the ZIP under the user’s
Applications folder, checks its byte count and SHA-256 before extraction,
then verifies the Developer ID team, bundle identity, build number and
macOS distribution policy before moving or launching the app.

The release owner fills in all four `NATIVE_MAC_*` values in
`plugin/release.conf` from the published ZIP produced by `scripts/release.sh`.
Use its HTTPS URL, SHA-256, byte count and `CFBundleVersion`. The empty
defaults leave native downloads unavailable. The browser release has its
own installer and update command.

The CLI installs into `~/Applications`. It can detect and open a verified
copy in `/Applications`, where update and removal are manual. Native
removal requires an explicit data choice. The delete choice covers the
sandbox container, including notes and settings. Files saved elsewhere,
Keychain items and provider accounts are outside that scope. The status
result measures the app process. Account readiness and Brief progress
are handled by the app.

After an interruption, use `native-status` to check for pending
recovery. The lifecycle command checks and restores the previous
bundle on `native-open`. Leave failed recovery files in place.
