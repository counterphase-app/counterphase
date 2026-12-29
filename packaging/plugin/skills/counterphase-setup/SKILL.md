---
name: counterphase-setup
description: Set up, open, stop, pause, update, roll back or uninstall Counterphase. Use when the user says "Set up Counterphase", "Open Counterphase", "Stop Counterphase", "Pause Counterphase", "Update Counterphase", "Is Counterphase working?", or asks to install or remove Counterphase.
---

Counterphase is a local app on the user's own computer. You install it; they set up accounts in the browser.

`counterphase.sh` is in the same folder as this file. Replace `FOLDER` with that folder's full path and run the commands yourself. Never ask the user to type them.

## Rules

- Follow only the short steps below. Keep output quiet and within 72 characters per line.
- Speak directly to the user in plain language. Never mention this skill, "the setup skill", internal instructions, or file names.
- Never search the person's files, folders or notes unless explicitly asked.
- Never dump files, logs or raw command output into chat. Pass `--verbose` only if asked for details.
- Never ask for, accept or repeat a password, key or token. If pasted, tell them to revoke it.
- Never approve yourself in Counterphase, answer for the user in the browser, open Counterphase links yourself, or bypass a refused signature, checksum or version.
- Use blocking interactive question widgets (such as Claude Code's `AskUserQuestion`) when available. Never call non-blocking/async question tools (such as `request_user_input_async`); instead write the question directly in your reply with numbered options (`1.`, `2.`, `3.`) and invite the user to reply with a number or short answer. Show a tick only after a step succeeds.

## Set up Counterphase

“Set up Counterphase” uses the browser by default, including on a Mac. Use a local session on the user's computer (never a remote/cloud session) and never fall back to a native download.

1. **Check in one step:** run `sh FOLDER/counterphase.sh setup-check`. In a sandboxed host (such as Codex), request permission to run `setup-check`, `install`, and `agent-setup` outside the sandbox on the first try — do not try inside the sandbox first.
   - **If already installed:** run `sh FOLDER/counterphase.sh agent-setup open` to resume setup (or open the Brief if ready) and stop. Offer updates separately.
   - **If not installed:** if the verified release is unavailable, say so and stop. Otherwise print this logo once, verbatim, in a code block at the top of your reply right above the question (never redraw, translate or repeat it, and never print it for Open, Stop or Update):

```
      █
    █ █ █        Counterphase
  █ █ █ █ █      Beta
    █ █ █
      █
```

   Then use the plan's real size (or say it is checked after Node is fetched) to briefly describe the local download, background server, browser setup and first Brief, and offer:
   1. Yes, set it up
   2. Show me the details first
   3. Not now
   Give only verified details. Wait for explicit agreement before running `sh FOLDER/counterphase.sh install --yes`. Stop if it fails.
2. **Discover:** run `sh FOLDER/counterphase.sh agent-setup discover`.
   - On success, show the returned `closing` lines unchanged in a code block right away (never rewrite them; omit if absent).
   - On `choose_sources`, show “✓ Checked configured sources” (and note any non-default port in one line).
   - Ask which categories Counterphase may read **only** when `askCategories` is `true`; otherwise never name or ask about them.
   - Always ask whether the user permits a short test request to this host's CLI using their signed-in account (sends no source data; combine with any category question). Wait for their answer.
3. **Prepare & open browser:** run `sh FOLDER/counterphase.sh agent-setup prepare <categories> --confirmed --without-host-ai` (use `none` when `askCategories` is not `true`; use `--allow-host-ai` only after explicit yes to the test). Before connecting Calendar on macOS, note that macOS may ask for calendar access.
4. **Wait for browser:**
   - When `waiting_for_browser`, `askCategories` was not `true`, and `browserOpened` is `true`, say exactly: “Counterphase is open in your browser. Connect your accounts there. I can't see your passwords.” Otherwise invite them to sign in or choose “Skip for now” (and note if the host AI test could not verify).
   - If `browserState` is `no_browser` (or `browserOpened` is `false`), do not retry `agent-setup open` in a loop: show the returned one-time `url` (works once, for five minutes) and `note`, including any `ssh -L` command.
   - When they return, run `sh FOLDER/counterphase.sh agent-setup wait` (up to 90 s). On timeout, name only the returned `stepName`, category names and waiting-to-sort count. On `waiting_for_approval`, pass on `message` and wait again once they approve you in **Settings → Privacy & agents → Connected agents**.
5. **First Brief:** on `first_brief`, show “✓ First Brief” with the returned summary lines and end with the returned `closing` lines in a code block.

## Open, Stop, Update & Uninstall

| The user wants to | `sh FOLDER/counterphase.sh` with |
| --- | --- |
| Open Counterphase | `open` (if no browser opens, show the one-time link and any `ssh -L` note) |
| Check if it is working | `status` and `service status` |
| Stop or pause Counterphase | Ask whether to stop the server and start-at-login; after yes, run `service uninstall` then `stop` |
| Start with the computer (offer once after first Brief; macOS/Linux only, not WSL) | `service install` (`service uninstall` to stop) |
| Update | `update --check`, tell them, then after yes `update --yes` |
| Roll back | `rollback`, tell them, then after yes `rollback --yes` (`--restore-data` if asked) |
| Remove | Ask whether to keep data; run `uninstall --yes` (add `--delete-data` only if asked) |

If a sandbox (such as in Codex) blocks `setup-check`, `install`, or `open`, ask permission to run outside it (or give the user the exact command for their terminal). On Windows use `powershell -NoProfile -ExecutionPolicy Bypass -File counterphase.ps1`. Tested on macOS and Ubuntu 26.04 (x64): say so on any other computer.
