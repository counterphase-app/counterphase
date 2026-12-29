# Counterphase development

The browser client and server live in `web/`. Read [setup and architecture](web/README.md). Use Node.js 24.24 or later. Use synthetic fixtures and run the relevant test with `node --test web/tests/<name>.test.mjs`. Keep mail, calendar and agent permissions separate. The following instructions apply only to the earlier Mac beta.

---

# Counterphase — notes for coding agents

Counterphase is a native Mac app (Swift 6, SwiftUI, macOS 15 or later, Apple silicon). Read [README.md](README.md) and
[CONTRIBUTING.md](CONTRIBUTING.md) first; [PROJECT.md](PROJECT.md) is the product brief and roadmap.

## Build and test

```sh
make counterphase                    # Debug build of the app
cd Packages/ToplineKit && swift test # unit tests
```

The code lives in the Swift package `Packages/ToplineKit`; the Xcode project is a thin app shell. (Topline was the
working name, and the package still carries it.)

## Rules

- Native Swift 6 with strict concurrency and SwiftUI, macOS first. Keep the app fast and light; add a dependency only
  when it clearly earns its place.
- **No real personal data** in code, fixtures, prompts, tests or screenshots. Use invented names and reserved
  addresses such as `example.com`.
- Tests never open visible windows, play media, use the network or need real accounts. Use the fixtures and the
  in-memory stores that are already there.
- Upstream first: when an action can happen in the real service (archive, read, flag, send, RSVP), do it there;
  anything kept only on the Mac must say so.
- Nothing leaves the Mac without the user's choice: cloud models need the user's consent and key, and text from mail,
  feeds and the web is untrusted input to every model.
- UI copy in British English: short, plain, full sentences. Titles stay short; longer explanations go in hover help.
- One topic per pull request, with tests for the behaviour you change.
