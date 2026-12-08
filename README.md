# Counterphase

Counterphase is a Mac app that works like noise cancellation for incoming information. It reads your mail, reminders, calendar, feeds, podcasts and messages from your AI agents, puts what needs you at the top, holds back what can wait, and helps you deal with things quickly using AI that can run entirely on your Mac.

I made it because it helps me. I don't know if anyone else is interested, but if you are and would like to help build it, contributions are welcome.

![Counterphase Brief: AT A GLANCE overview, agents waiting for you, today's agenda and the side panel](site/img/brief.webp)

## What it does

- **Brief and Ask:** one calm page for today, with 1-click Archive and full keyboard navigation. Ask answers from what your items say, shows its sources, and offers Reply, New email, Add event and Add reminder.
- **Mail:** iCloud, Gmail and Outlook, sorted on your Mac into what matters now, what is worth reading and what can wait.
- **Feeds and podcasts:** RSS, newsletters, YouTube, Mastodon, Bluesky and X via Grok; a podcast player with transcripts (from the show, or made on your Mac if you choose) that you can summarise and ask about.
- **Read later, Agents and Agenda:** a Reading list where each kind looks different; your coding and personal agents in one place; calendar and reminders together.
- **It learns:** the What Counterphase learnt card shows, in plain words, what your actions have taught it.

## Status

Counterphase is an **early beta**. I use it every day, but it changes often, some parts are unfinished, and things will break. Please keep that in mind before you point it at an inbox you care about.

Your data stays on your Mac. If you choose a cloud model, the text for each task goes to that provider under your own API key; you can use a local model instead, or switch AI off.

## Requirements

- macOS 15 or later
- A Mac with Apple silicon (M1 or later); Intel Macs are not supported
- For building from source: Xcode 26 or later (Swift 6)

## Install

**Download:** get the latest `.dmg` from [counterphase.app/download](https://counterphase.app/download), open it and drag Counterphase to Applications.

**Homebrew:**

```sh
brew tap counterphase-app/tap
brew install --cask counterphase
```

The cask lives in [counterphase-app/homebrew-tap](https://github.com/counterphase-app/homebrew-tap). Releases are signed with a Developer ID and notarised by Apple, and Counterphase updates itself (Settings → General, or Check for Updates… in the Counterphase menu). What changed in each version is in [CHANGELOG.md](CHANGELOG.md) and on [counterphase.app/changelog.html](https://counterphase.app/changelog.html).

The on-device models (the GLiNER classifier and the built-in assistant model) are not part of the download. Counterphase offers to fetch them during setup, and you can skip them.

## Build from source

```sh
git clone https://github.com/counterphase-app/counterphase.git
cd counterphase
make counterphase       # Debug build into .build/xcode
make counterphase-run   # build, install to ~/Applications and launch
make test               # the package's unit tests (swift test)
```

The code lives in the Swift package `Packages/ToplineKit`; the Xcode project is a thin app shell around it. (Topline was the project's working name, and the package and project still carry it.) To build with your own signing team, change `DEVELOPMENT_TEAM` in the Counterphase target.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues go through [SECURITY.md](SECURITY.md), not public issues.

## Disclaimer

Counterphase is a personal project, provided as is, without warranty (see [LICENSE](LICENSE)). Use it at your own risk. AI summaries and suggestions can be wrong; check anything important. You are responsible for what you send and to whom.

## Licence

MIT. See [LICENSE](LICENSE).
