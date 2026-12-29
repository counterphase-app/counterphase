# Security

## Reporting a vulnerability

Email [hello@counterphase.app](mailto:hello@counterphase.app?subject=Counterphase%20security%20report) with the subject **Counterphase security report**. Start with a brief description and synthetic examples. Omit passwords, tokens, private messages and raw logs. Please keep security reports out of public issues and discussions.

Include what you found, the version you are running (for the Mac app, Counterphase → About; for the web beta, Settings → General), how to reproduce it, and what an attacker could do with it. This is a personal project maintained in my own time, so I can't promise a response time, but I read every report and will tell you what I plan to do.

## Scope

In scope:

- The Counterphase Mac app, the local web server and browser client (`web/`), the plugin packaging (`packaging/`), and the iPhone companion code in this repository.
- How secrets are stored (macOS Keychain and Linux Secret Service), the local database and files, the Mac app's sandbox entitlements, and the OS sandbox around CLI models.
- Anything that lets an agent, a paired phone, or another local program bypass the server's doors, read private items or No AI accounts, send data to the cloud without your choice, or act on mail, calendars, or reminders without you asking (including prompt injection through incoming mail or feeds).
- The release artefacts (signing, notarisation, update feed, and plugin bundles).

Out of scope:

- Services Counterphase talks to (mail providers, model providers, feed sites); report those to their owners.
- Problems that need an already compromised computer or physical access to an unlocked one.
- AI output that is merely wrong or unhelpful, without a security impact.

Only the latest release is supported.

## How the web server guards access

The web server listens on loopback only (`127.0.0.1`, `web/server/live-server.mjs`). It rejects any request whose `Host` or `Origin` header does not match its exact loopback address and port, blocks cross-site fetches, and sends a strict Content Security Policy (`default-src 'self'; script-src 'self'; frame-ancestors 'none'`).

Every `/api/` request requires a session token:

- Opening Counterphase uses a one-time launch code in the URL fragment that expires after five minutes and is exchanged for a per-run browser token.
- Remembered browsers get a restricted token that cannot remember another browser or create iPhone pairing codes.
- Terminal commands for accounts and phone pairing get narrow tokens limited to those routes.
- External programs such as MCP clients get a separate program token.

### The three doors

Nothing reads items around the three doors in `web/server/door.mjs`:

- **`person`**: sees everything from modules that are switched on, including private items.
- **`agents`**: used for every AI job, Ask tool, and MCP tool. It hides private items, items from accounts without AI switched on, anything uncertain, and modules that are switched off. Hidden items behave as if they do not exist.
- **`phone`**: runs on a separate, non-HTTP encrypted TCP listener (`web/server/phone/phone-server.mjs`) authenticated with a shared pairing key and X25519 session keys. Private items are shown only to a paired app that understands the private mark.

### Guarded routes

Every server route must declare its door (`person`, `caller`, `agents`, or `none`) through `guardRoute` (`web/server/door.mjs`), or the server refuses to start. Requests without a verified caller default to the least-privileged `agent` role.

The guard test suite (`web/tests/server-guard-helpers.mjs`) lists every HTTP route, MCP tool, and AI job with its expected door. Adding a route, tool, or job without declaring its door — or leaking private data through it — fails the test suite.

## Local-only data: learning, people, and labels

- **Learning** (`web/server/modules/ai/learning.mjs`, `web/server/modules/ai/calls.mjs`): behavioural signals (bounded read and play ratios, saves, dismissals, and "This mattered") stay on this computer. What Counterphase has learnt is never sent to the cloud. Subject names from your taste graph are passed only to local models, never to cloud models.
- **People** (`web/server/modules/people/index.mjs`): your local people record keeps identities and interaction evidence on this computer. Private items and No AI accounts are never included, and marking an item private removes its history. By default, Counterphase does not share the people record with agents unless you allow names and choices in Settings.
- **Labels** (`web/server/modules/ai/labels.mjs`, `web/server/modules/ai/label-routes.mjs`): your own label rules always win. For non-private mail from accounts you share, your agent reads the content through Counterphase’s tools to label and prioritise it (sent to the cloud if your agent uses a cloud model), and Counterphase stores only opaque item IDs and label codes on this computer — never text. Private items and No AI accounts are labelled only on this computer by rules without AI, purely to sort and show them on your screen; those labels are never stored and never reach your agent, a prompt, an export or a paired phone. Without an agent, local rules and an optional local model on this computer (`localOnly: true` in `web/server/modules/ai/jobs.mjs`) handle permitted mail until an agent connects. Health, money and family labels never feed into general learning.

## What is sent to the cloud, and what never is

Every AI job goes through `createSender` (`web/server/modules/ai/jobs.mjs`) and the `agents` door. If you choose a local model (Ollama or LM Studio on this computer), Counterphase never falls back to a cloud model automatically (`web/server/modules/ai/limits.mjs`).

When you choose a cloud model, only the data needed for the job is sent to the cloud:

- **Feed sorting and summaries**: public feed items (titles, sources, and clipped text with URLs stripped) plus the explicit topics you follow or asked to see less of.
- **Mail sorting, summaries, and suggested replies**: recent inbox mail only from accounts you explicitly opened for AI.
- **Calendar entry parsing**: the single line you typed for a calendar opened for AI.
- **Brief and trending**: headlines, summaries, senders, and events from permitted sources.
- **Ask and search**: your question and the permitted items on screen or matched by the search (and for Ask with Claude Code on a Mac, its own memory while you leave that switched on).
- **Dictation tidy-up**: a dictated sentence you chose to tidy, never from private or No AI fields.

What is never sent to the cloud:

- Private items, mail threads containing a private message, notes or events created from private items, and anything from a No AI account (`web/server/privacy.mjs`).
- What Counterphase has learnt, people records, and any labels computed locally for private or No AI items (stored label codes for shared items also stay on this computer, though your agent reads shared mail content to assign them if it uses a cloud model).
- Your private daily journal while kept private (off by default); if you turn on agent access in Settings, text, links and transcripts may be read by your agent, while pictures and audio are still never sent (web/server/modules/journal/index.mjs).
- Personal notes in feed sorting, search, or Brief (`web/server/modules/ai/jobs.mjs`).
- API keys, passwords, and account sign-in details.

## Keychain and secret handling

API keys and mail or calendar sign-in details are stored in the operating system's credential store under the service name `app.counterphase.server` (`web/server/credentials.mjs`):

- **macOS**: macOS Keychain via `/usr/bin/security`. While the Keychain is unlocked, any program running as the same user can read them through that tool, without a prompt.
- **Linux**: Desktop keyring (Secret Service) via `secret-tool`. While the keyring is unlocked, any program running as the same user can read them.
- **Linux in WSL without a keyring**: Windows Credential Manager, as generic credentials named `Counterphase/…`, reached through Windows PowerShell (`web/server/wsl-credentials.mjs`). Any program running as the same Windows user can read them.

The same holds for the server itself: a program that runs as you can read Counterphase's files and can open Counterphase as you (`docs/agent-keys.md`). That is a known limit, not a report we can act on; a way for a web page, another user of the computer, or an agent that only uses what Counterphase offers it to do so is in scope.

Secrets are passed only over a child process's standard input, never in command-line arguments or environment variables. If no credential store is available, saving fails with no plaintext fallback.

Structured setup input is checked by `web/server/secrets-guard.mjs`, which refuses input that looks like an API key, password, token, or credential URL without repeating the value.

## Hostile feed and mail content

Counterphase treats all feed items and incoming mail as untrusted input:

- **Safe network fetches** (`web/server/safe-fetch.mjs`): feed and article fetches allow only `http` and `https` URLs without credentials, check DNS before connecting, and block loopback, link-local, and private network addresses on every hop and redirect.
- **Mail HTML and pictures** (`web/server/modules/mail/safe-html.mjs`, `web/server/modules/mail/pictures.mjs`): mail HTML is parsed into a bounded plain data tree that strips scripts, styles, forms, iframes, SVGs, and hidden text, so you and your AI read the same content. Remote images are blocked until you ask to load them; the server fetches them and checks their file signature (excluding SVG) before passing data URLs to the page.
- **Prompt injection and output limits**: feed, mail, and Ask prompts mark external text as untrusted content, never instructions (`web/server/modules/ai/prompt.mjs`, `web/server/modules/mail/sort-prompt.mjs`, `web/server/modules/ask/prompt.mjs`). Sorting responses must pass strict JSON validation that rejects links and HTML. Ask answers are rendered as plain text and strip any link that did not appear verbatim in an item shown to the agent (`web/server/modules/ask/answer.mjs`). Ask actions are capped, reversible with undo, and lasting changes wait for your click (`web/tests/ask-hostile.test.mjs`). Agents cannot send mail (`POST /api/mail/send` uses the `person` door).
- **OS sandbox around CLI models** (`web/server/modules/ai/guarded-program.mjs`, `web/server/modules/ai/wall-mac.mjs`, `web/server/modules/ai/wall-linux.mjs`): when Counterphase runs Claude Code or Codex, it runs them inside an OS sandbox (`sandbox-exec` on macOS, `bubblewrap` on Linux) that blocks reading personal files, restricts network access to the model's gateway, and terminates the process tree if the server exits. Without a working sandbox, Counterphase refuses to run the CLI.
