# CounterphaseReminders.app (macOS Apple Reminders helper)

Small local-only macOS helper (`LSUIElement=true`, `Foundation` + `EventKit` only, zero network code or entitlements).

- Launched via LaunchServices (`/usr/bin/open -g -j -a web/helpers/CounterphaseReminders.app --args --socket <path>`) **only** when the person clicks Connect in Settings or Setup — never at install or server start.
- Listens on a `0600` Unix domain socket inside a `0700` folder in Counterphase's data directory (`<dataDir>/rem/s`), checks `getpeereid` (same user only), accepts only `status`, `list`, `complete`, `uncomplete`, `create`, `update` and `delete`, and exits after 60 s idle. A copy built before `uncomplete`, `update`, `delete` and due times must be built again.

## Build (macOS)

```bash
web/helpers/reminders-helper/build.sh
```

Builds a universal (`arm64` + `x86_64`) binary and ad-hoc signs `web/helpers/CounterphaseReminders.app` (release Developer ID signing and notarisation happen separately during release packaging).

## Packaging with `git archive web`

The Swift source and `build.sh` live under `web/helpers/reminders-helper/` so `git archive` includes them automatically. The compiled bundle (`web/helpers/CounterphaseReminders.app`) is gitignored; to include it in a `git archive web` copy on macOS, either build directly into the archive copy:

```bash
web/helpers/reminders-helper/build.sh /path/to/archive-copy/helpers/CounterphaseReminders.app
```

or copy the built bundle from `web/helpers/CounterphaseReminders.app` into `<archive-copy>/helpers/CounterphaseReminders.app`. When the bundle is absent, Counterphase hides the Apple Reminders row cleanly.

## Tests

```bash
cd web/helpers/reminders-helper && swift test
```

Tests run exclusively against an in-memory `FakeRemindersStore` behind the `RemindersStore` protocol plus read-only `authorizationStatus()` — they never request Reminders permission or read the machine's real Reminders database.
