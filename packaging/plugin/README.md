# Counterphase plugin

**Counterphase · Beta.** A ready-to-use browser interface for your email, calendar, feeds and tasks, organised by your agent. The browser version has been tested on macOS and Ubuntu 26.04 (x64).

## Plugin setup

Use the [browser beta kit guide](../../README.md#get-started) for Claude Code, Codex, Antigravity or a standalone install. The repository marketplace lists the source plugin, `counterphase-web`.

In a local session, say “Set up Counterphase”. On a Mac this starts
the local server in the background and opens setup in the browser.
The browser is also the default for “Open Counterphase”.
`setup-plan` and `plan` both check the signed browser release.
A missing browser release stops setup. There is no native fallback.

- [Claude Code plugin installation](https://code.claude.com/docs/en/plugins/install-and-manage)
- [Claude Code Desktop](https://code.claude.com/docs/en/desktop)
- [Codex CLI command reference](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-plugin)
- [OpenAI plugin packaging and local marketplaces](https://developers.openai.com/plugins/build/plugins)
- [OpenAI MCP Apps UI and host requirements](https://developers.openai.com/plugins/build/chatgpt-ui)

## For developers


| File | Purpose |
| --- | --- |
| `counterphase.sh` | Entry point. Finds or fetches a runtime, then runs the installer or the installed Counterphase |
| `counterphase.ps1` | The same for Windows PowerShell, not tested yet |
| `install.sh`, `install.ps1` | Quiet one-step plugin installer for Claude Code and Codex (macOS/Linux and Windows PowerShell) |
| `installer.mjs`, `lib/` | Download, checks, install, update, rollback and uninstall |
| `release.conf` | Official address, public keys, version floor and the pinned Node checksums |
