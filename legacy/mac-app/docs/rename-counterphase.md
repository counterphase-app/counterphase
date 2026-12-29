# Antiphase → Counterphase

The app was renamed on 2 December 2026, before any beta tester had a build. This page says what changed, how an
existing install moves over, and what phase 2 renamed inside the code.

## What changed (phase 1)

| | Before | Now |
|---|---|---|
| App | `Antiphase.app` | `Counterphase.app` (`make counterphase`, `make counterphase-run`) |
| Bundle id | `dev.mpuricelli.antiphase` | `dev.mpuricelli.counterphase` |
| Keychain service | `dev.mpuricelli.antiphase` | `dev.mpuricelli.counterphase` |
| Outlook redirect | `msauth.dev.mpuricelli.antiphase://auth` | `msauth.dev.mpuricelli.counterphase://auth` |
| Data folder (in the container) | `Application Support/Antiphase/antiphase.sqlite` | `Application Support/Counterphase/counterphase.sqlite` |
| Config file | `antiphase.toml`, `antiphase.schema.json`, `~/.config/antiphase` | `counterphase.toml`, `counterphase.schema.json`, `~/.config/counterphase` |
| Agent posts | `antiphase.post/1`, `antiphase.status/1`, `antiphase-out/` | `counterphase.post/1`, `counterphase.status/1`, `counterphase-out/` |
| Agent environment | `ANTIPHASE_AGENT`, `ANTIPHASE_AGENT_KEY`, … | `COUNTERPHASE_AGENT`, `COUNTERPHASE_AGENT_KEY`, … |
| Preferences keys | `antiphase.replyAutosave.v1`, `antiphase.brief.chipNudgeDone` | `counterphase.…` |

Old names that stay readable:

- **Posts.** `antiphase.post/1` is accepted on input and read as `counterphase.post/1` (the signature covers the
  file's own bytes, so it still verifies). The skill's `antiphase-post` script rewrites the old id before signing.
- **Agent environment.** The skill script falls back to each `ANTIPHASE_*` variable when its `COUNTERPHASE_*`
  variable is not set.
- **Config file.** When the chosen folder has `antiphase.toml` and no `counterphase.toml`, the app renames the file,
  points its schema line at `counterphase.schema.json` and removes the old generated `antiphase.schema.json`. When
  both exist, `counterphase.toml` wins and nothing is touched. Choosing the folder suggests `~/.config/antiphase` when
  only that one exists. The folder itself keeps its name; rename it by hand if you like.
- **Data folder.** On launch, an `Application Support/Antiphase` folder in the container is moved to `Counterphase`
  and its database files are renamed, unless a `Counterphase` folder already exists.
- **Preferences.** The two keys above are read under their old names when the new ones are absent.
- **Out folder.** The app writes receipts to whichever folder you grant; an existing `antiphase-out` keeps working.
- **Make.** `make antiphase` and `make antiphase-run` still work and print a deprecation line.

## Moving an existing install

A new bundle id means a new, empty sandbox container, and a sandboxed app cannot read another app's container. So
the move is a one-time copy made outside the sandbox:

1. Build and open Counterphase once (`make counterphase-run`), then quit it. This creates its container.
2. Quit Antiphase.
3. Run `make migrate-from-antiphase` (or `scripts/migrate-from-antiphase.sh --dry-run` first to see what it
   would do). macOS asks whether your terminal may access data from other apps; allow it.
4. Open Counterphase.

The script copies the old container's Application Support (database, downloaded models, Telegram files) and its
preferences into the new container. It moves anything it replaces in the new container aside
(`*.before-migration-<time>`), never deletes the old container, and refuses to run twice unless you pass `--force`.
At the end it offers to remove `Antiphase.app`, and only does so if you type `y`.

Then, by hand:

- **Passwords and keys.** Enter mail passwords, model API keys and other keys again (Settings → Accounts,
  Settings → Models, and the panes that use a key). They are in the data-protection keychain under the old app's
  access group, which Counterphase cannot read; the script cannot copy them either.
- **Folders.** Choose the config folder (Settings → Privacy and data → Config file), the personal-agent folders (Settings → Agents) and
  any knowledge or export folders again. They were saved as security-scoped bookmarks, which only the app that made
  them can open.
- **Permissions.** Allow Calendars, Reminders and Location again when macOS asks; they are granted per app.
- **Outlook.** Add `msauth.dev.mpuricelli.counterphase://auth` to your Entra registration and sign in again
  ([outlook-oauth.md](outlook-oauth.md)).
- **Agents.** Give agents the `COUNTERPHASE_*` names when convenient; the old names keep working meanwhile.

## Phase 2 (internal names)

Done on 2 December 2026, with no change in behaviour. The Swift modules and targets are `CounterphaseCore`,
`CounterphaseStore`, `CounterphaseMail`, `CounterphaseModels`, `CounterphaseDispatch`, `CounterphaseConfig` and
`CounterphaseUI` (with matching `…Tests` targets); the types and properties follow (`CounterphaseRuntime`,
`CounterphaseStore`, `CounterphaseSchema`, `KeychainStore.counterphase`, `counterphaseTheme()`, …). The app's folder is
`CounterphaseApp/` (`Counterphase.entitlements`), its build settings `Config/Counterphase.xcconfig`, and the Xcode
target and scheme `Counterphase`. The briefs, the post spec and the design folders are `docs/briefs/counterphase-*.md`,
`docs/specs/counterphase-post-1.md` and `docs/design/counterphase-*`. The prototype in `tools/nc` says Counterphase.
Test-only environment variables are `COUNTERPHASE_SNAPSHOTS`, `COUNTERPHASE_GLINER_MODEL_DIR` and the like.

The skill moved from `skills/antiphase/` to `skills/counterphase/` (front matter `name: counterphase`), and its script
from `antiphase-post` to `counterphase-post`. A small `antiphase-post` stays beside it: it prints a deprecation line on
stderr and runs `counterphase-post` with the same arguments. Agents that copied the old folder keep working until it
is replaced; copy the new folder into each agent's skills (for example `~/.claude/skills/counterphase`) and remove the
old `antiphase` folder there.

Still read under the old names, on purpose: everything listed under "Old names that stay readable" above. When to
stop reading them is still open.

## Why this approach

- Apple has no supported way to move a sandbox container to a new bundle id. The container migration manifest
  (`container-migration.plist`) only moves files from outside the sandbox into an app's container on first launch,
  and an app with a different bundle id is a different app as far as macOS is concerned.
  [Apple: Migrating your app's files to its App Sandbox container](https://developer.apple.com/documentation/security/migrating-your-app-s-files-to-its-app-sandbox-container),
  [Apple Developer Forums: container-migration.plist](https://developer.apple.com/forums/thread/763674),
  [Apple Developer Forums: migration of bundle ids](https://developer.apple.com/forums/thread/766165).
- Since macOS 14, reading another app's container asks the user ("would like to access data from other apps"), so
  a copy has to be a visible, deliberate step rather than something the app does silently.
  [Apple: Protecting local app data using containers](https://developer.apple.com/documentation/xcode/protecting-local-app-data-using-containers),
  [Apple Developer Forums thread 742147](https://developer.apple.com/forums/thread/742147).
- The default keychain access group is the team id plus the bundle id, so items saved by the old app are not visible
  to the new one without a shared access group, which the old app never declared.
  [Apple: Sharing access to keychain items among a collection of apps](https://developer.apple.com/documentation/security/sharing-access-to-keychain-items-among-a-collection-of-apps),
  [Apple Developer Forums: migrating a keychain entry to a rewritten app](https://developer.apple.com/forums/thread/765467).
- Preferences are copied with `defaults export` and `defaults import` rather than by copying the plist, so the
  preferences daemon's cache cannot overwrite them. `defaults` accepts a plist path as the domain (`man defaults`).
