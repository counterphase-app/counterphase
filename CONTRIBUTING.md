# Contributing to the browser version

Fork the repo and follow the [setup guide](README.md). Use synthetic data, add a focused test under `web/tests/` and run it with `node --test web/tests/<name>.test.mjs`. Include the steps you verified in your pull request. Please [suggest larger changes first](https://github.com/counterphase-app/counterphase/issues/new?template=feature_idea.yml). Report security problems [privately](SECURITY.md). The remaining build instructions cover the earlier Mac beta.

---

# Contributing

Thank you for thinking about it. Counterphase is a hobby project: I build it because it helps me, and I review issues and pull requests in my own time, so replies may take a while.

## Before you start

- **Small fixes** (a bug, a typo, a clearer message) are welcome as pull requests straight away.
- **Larger changes** (a new source, a new screen, a change to how items are sorted, a new dependency): please open an issue or a discussion first, so we can agree on the approach before you spend time on it.
- Security problems go through [SECURITY.md](SECURITY.md), never a public issue.

I'm not looking for paid help, sponsorship or commercial partnerships.

## Build and test

You need macOS 15 or later on Apple silicon and Xcode 26 or later.

```sh
make counterphase                    # build the app (Debug)
cd Packages/ToplineKit && swift test # unit tests
```

`make counterphase-run` builds, installs the app to `~/Applications` and launches it. Tests must never open visible windows, play media or need your real accounts: use the fixtures and in-memory stores that are already there. Tests that need a downloaded model skip themselves unless `COUNTERPHASE_GLINER_MODEL_DIR` or `COUNTERPHASE_BUILTIN_MODEL_DIR` is set; snapshot renders run only with the `COUNTERPHASE_*_SNAPSHOTS` variables.

## Style

- Swift 6 with strict concurrency, SwiftUI, macOS first. Code lives in `Packages/ToplineKit`; the app target stays a thin shell.
- Keep the app fast and light; avoid new dependencies unless they clearly earn their place.
- UI copy is in British English: short, plain and in full sentences. Titles stay short; longer explanations go in hover help.
- Never put real personal data (names, addresses, messages) in code, fixtures, tests or screenshots. Use invented examples and reserved addresses such as `example.com`.
- One topic per pull request, with tests for behaviour you change.

## Licence

Counterphase is MIT-licensed. By contributing, you agree that your contribution is licensed under the same MIT licence (inbound = outbound). There is no contributor licence agreement to sign.
