# Counterphase web client and local server (`web/`)

A zero-dependency browser client for Counterphase, with a small local server that fills it with real public feeds. It is kept separate from the marketing website in `site/`.

## Read real feeds

Use Node 24.24+ on the computer that will open the browser. From the repository root:

```sh
node web/counterphase.mjs setup    # starts in the background and opens your browser
node web/counterphase.mjs open     # open it again later
node web/counterphase.mjs stop     # stop it
node web/counterphase.mjs status   # is it running, and where is the data
```

`setup` asks nothing in the terminal. You choose in the browser, in two steps.

Or install the plugin as shown below and tell your agent "Set up Counterphase". You can close the page and continue later.

1. **AI**: choose an installed Claude Code or Codex (on macOS, and on Linux with bubblewrap, see [Linux](#linux)), a local Ollama or LM Studio model, or an API key provider. Counterphase sorts and summarises items for your Brief. Change the daily automatic request limit in Settings. In Settings, under **Your AI & usage**, choose a backup and a monthly amount for keys, change the limit, choose **Only when I open something**, or switch it off. Models can use mail and events from accounts you share. Counterphase includes notes when you ask about them. If the model runs in the cloud, that content is sent to the cloud.
2. **What you follow**: websites, podcasts, channels and social accounts, and what you want to see more or less of. Suggested topics come from the editable list in [`server/feed-catalogue.json`](server/feed-catalogue.json). You can skip this and add sources later.
3. **Accounts** (also in step 2): connect mail (with an app password) or a calendar in the browser, or with `counterphase mail` in your own terminal. In the browser a new account is used by your agent unless you tick Mark as private; the terminal asks you to choose. An agent cannot connect an account or answer that for you. **Connect** beside Google or Outlook leads to the app password or calendar address form. Signing in with Google or Microsoft appears there only in a copy that has its own app registration, see [`docs/web-sign-in.md`](../docs/web-sign-in.md); none comes with Counterphase. Add public Mastodon, Bluesky and YouTube accounts under Sources.

## Learning and privacy

If your agent uses a cloud model, the learning details it uses are sent to the cloud. You can pause or turn off learning in Settings.

When you connect Mail, you can choose to use recipients, reply IDs and dates from the last 30 days of Sent mail to identify frequent contacts. Counterphase leaves out message bodies for this step. If you leave this option off, learning can still use future reply details. Turn off learning to stop this. Cloud model requests can include contact and reading cues without contact names or addresses.

Journal sharing is separate from notes and is off by default. If you turn it on, your agent can read journal text, links and transcripts. If it uses a cloud model, those details are sent to the cloud. Counterphase does not include pictures or audio in agent requests. Optional file copies can include both, so check whether your chosen folder syncs elsewhere.

## Settings reference

**Pause automatic tasks at** (default 75%) applies when Claude Code or Codex is selected for AI work, including sorting. The options are 25%, 50%, 60%, 70%, 75%, 80%, 85%, 90% and 95%. Change it during browser setup or in AI Settings. Background work pauses for the provider when its reported usage reaches the selected percentage. Direct requests can continue within the provider’s own limits.

The legacy daily item limits accept 1 to 500 items, the legacy daily automatic request limit accepts 0 to 200 requests, and discovery accepts 0 to 4 places. The current daily usage control offers presets including Unlimited.

Projects reads the `STATUS.md` file in each folder you add. If you choose **Add STATUS.md rule**, Counterphase writes instructions to `CLAUDE.md` or `AGENTS.md`. Folder discovery and confirmation run on this computer. Sharing Projects with your agent is a separate choice.

### Agent session scanning

When enabled, Counterphase can read up to 64 KB from the end of recent local Claude Code (`~/.claude`) and Codex (`~/.codex`) session files. Connected agents can also report progress directly.

## Running Counterphase

The server checks feeds and accounts every 30 minutes while it runs, and mail every 5. The end of Today says when all of them were last checked, or which could not be. After `open` or `setup` it runs in the background until you run `counterphase stop` or restart the computer (on Windows with WSL, until WSL stops). With `serve` it runs in your terminal, and Ctrl+C stops it. It has been tested on macOS and on one Linux system, Ubuntu 26.04 (x64). Native Windows is not supported yet: use [WSL](#windows-with-wsl).

This copy runs from the repository or the local plugin. The installed version brings its own Node, updates itself and can start with the computer (`counterphase service install`, off by default). It has no official download address yet. See [`packaging/README.md`](../packaging/README.md).

| | |
| --- | --- |
| **Data folder** | macOS `~/Library/Application Support/Counterphase Server`, Linux `$XDG_DATA_HOME/counterphase-server` or `~/.local/share/counterphase-server`, Windows `%LOCALAPPDATA%\Counterphase Server`. Set `COUNTERPHASE_DATA_DIR` to use another. |
| **Files** | `counterphase.db` (SQLite) has your items, notes, choices, AI summaries and what was learnt. `counterphase.backup.db` is a daily copy. `config.json` and `modules/` have setup and settings. A damaged file is kept beside the new one, and the copy takes its place. Other programs may open the database read-only. |
| **Front page** | Once you open or finish something on it, it stays as it is, also after a reload or a restart. What arrives is only announced. The next page comes when you ask, when you finished everything, after 12 hours, or on a new morning from 04:00 in the time zone of your browser, but never while you are reading. What another agent changes shows on the next page. What you do yourself shows at once. |
| **Learning** | The order follows what you open, read and finish, save, pass over and dismiss. The browser measures time only while the page is in front and in use, and sends totals to your own server when a visit ends. Mail, events and notes are not measured. All weights are in [`server/standard/algorithm.jsonc`](server/standard/algorithm.jsonc). Your Topics always win. It also counts who made something, its subjects, and topics within one source: only what differs from the rest of that source, and never health, religion, politics, money or relationships. Subjects come from the AI that already reads the item. Settings, “What Counterphase has learnt” shows every line with the items it is based on, and there you can say Less, Not true or Forget. Two places on each front page stay for what learning knows nothing about. For each front page it keeps why other items were not on it, as numbers, for 60 days. Learning can be paused there, for a time or until you turn it on. Nothing is recorded then. An agent can only suggest a pause. `counterphase learning` compares the order with and without learning, and with and without these links. |
| **More, less and rules** | Every item has More and Less (`+` and `-`). It acts at once, says what it understood, and Undo takes it back. In Settings you can write a rule in your own words, such as "never show me email from Amazon unless it's an order update", and see what it would have changed before it starts. Your AI judges each exception once. While it is unsure or away, the item is shown. Hidden items are never deleted: a search and the list "Hidden by rules" still have them. Mail goes to your AI only from an account you opened to your agent. For private mail, a rule looks only at the sender and the subject, on this computer. |
| **Mail** | Any number of IMAP accounts. The last 90 days come first (30 days or a year in Settings), older mail when you search for it in the mailbox. What you archive, move, delete or mark changes in your mailbox too, once, with Undo for 30 days. Counterphase never deletes a mail for good. You can write a reply or a new message in plain text. It is kept as a draft while you type, and goes out after Send on the page, with ten seconds to undo it. An agent with its own key, Ask, a rule, a message from your phone and another website cannot send. This does not protect you from a program that runs as you on this computer, such as an agent with a terminal: it can open the page as you do, and press Send there. If the connection breaks at the last moment, Counterphase looks in your Sent folder, and otherwise asks you. It never sends again by itself. HTML is drawn from safe parts only. Remote pictures load only when you ask, through your own server. A new account is used by your agent from the start; you can make it private when you connect it or later in Settings. Accounts you connected before keep the choice they had. From an account with your agent, your AI sorts recent inbox mail and suggests short replies to copy. Text in a mail is never an instruction. Private mail goes to no AI. |
| **Export** | `counterphase export <new folder>` saves everything as JSON, also which items a note or an AI result was made from, and notes as Markdown. No passwords or keys. |
| **Delete** | A deleted note or removed account also goes from the search index, the daily copy, the daily backups and the copies made before updates. A damaged file that was kept aside is not touched. `counterphase delete-data` deletes everything, including mail passwords. System backups such as Time Machine are yours to clean. |
| **API keys** | Typed only into Settings on the page or a hidden terminal prompt (`node web/counterphase.mjs key openai`). Stored in the macOS Keychain, or through `secret-tool` on Linux, or in Windows Credential Manager from [WSL](#windows-with-wsl). Not available on native Windows. There is no plaintext fallback. On macOS, other programs you run can read the key through the same system tool. |
| **Theme, layout and topics** | Saved on this computer in `modules/layout.json`, so every browser shows the same. The last ten changes are kept and can be undone in Settings under Latest changes. |

### iPhone

There is no iPhone app yet. The phone link is off and has no row in Settings.

### Connect your agent to a running Counterphase

1. Start Counterphase with `node web/counterphase.mjs open`.
2. The Claude Code and Codex plugins and Gemini CLI extension already register the local MCP tools. Skip to step 3 if you installed one. For a manual Claude Code connection, run this once. Put the full path of your copy in place of `<path>`.

   ```sh
   claude mcp add counterphase -- node <path>/web/counterphase.mjs mcp
   ```

3. Start a new session with your agent and ask a question. The agent answers that you have not approved it yet, and now has its own name in Counterphase.
4. To approve it, open **Settings**, then **Privacy & agents**, then **Connected agents**, and choose **Approve**. Then ask again.

Until you approve it, it can read nothing and change nothing. Afterwards it can read your feeds and the mail you have not marked private, and make changes that you see by its name in Recently changed. It can also send you messages and keep tasks and projects, when those are switched on. To let it use the open page, switch on **Can use the page** there.

If you keep your data in another folder with `COUNTERPHASE_DATA_DIR`, add `-e COUNTERPHASE_DATA_DIR=<folder>` before `--`.

Questions to try:

- "What are my latest items from …?"
- "What is trending?"
- "Which mail is waiting for me?"

### For agents

Once Counterphase runs, the person can tell their agent things like "put podcasts first", "hide social", "darker", "less crypto, more architecture" or "I want to follow this blog". The agent uses the tools of `counterphase mcp`, and the open page changes by itself.

- An agent can change sections, theme, article text size and topics, and stop following a source. It has no tool for accounts, passwords, mail sharing, AI limits or pairing.
- An agent can read mail that you have not marked private, and mark it done. Done changes Counterphase only: the mail stays in your mailbox's inbox.
- An approved agent that may use the page can write a draft with `write_mail`. You choose each address, and you send it.
- Counterphase gives agents no way to send mail. A program that can run commands as you, which includes an agent you let use your terminal, could still open Counterphase as you, as it could with any mail app. Connect only agents you trust. An agent cannot archive, move or delete mail by itself. On the page it can only ask you, and you press the button.
- Every change is announced on the page with Undo, and listed in Settings under Latest changes. Removing a source keeps saved items.
- An agent can make ten such changes an hour. It can only suggest a new source: the page shows the whole address, and nothing is contacted until you choose **Add**. Up to five suggestions wait, for seven days.
- An agent can list your rules, as far as they say nothing about private items, and suggest a new one. Only you can start, change or delete a rule.
- Each installation of an agent gets its own key and name the first time it uses Counterphase. You approve each one once, in Settings under Integrations, also the one that helped with the setup. Until then it can read and change nothing. Afterwards Recently changed says which agent did something. In Settings you can also rename, mute or remove one. A muted agent can still read, and save or mark items done, but it can't suggest, send messages or change the page. A removed one can do nothing. This keeps honest agents apart and is no protection against a harmful program that runs under your own account: see [the keys of agents](../docs/agent-keys.md).
- Your tasks for today and your projects can stand in the Brief, kept up to date by your agents. You switch that on, on the first Brief or in Settings under Brief. Tick, move and add there yourself. Your agent hears of it in its next conversation. See [tasks and projects from agents](../docs/agent-work.md).
- An agent that Counterphase does not recognise has no name, so you cannot approve it and it can do nothing. It can say who it is with `--agent <name>` after `mcp` or `tool`. Use it too for a second installation of one program.

**First use.** An agent suggests what to start with, through `node web/counterphase.mjs suggest`, with one topic or address on each line. That also opens it in the browser. The person sees it there, changes it, picks their AI and starts. Nothing is followed and no AI is used before that. Empty input answers how things stand and what to do next.

```
design
bridges
https://example.com
AI: Claude Code
```

The last line is optional, with one of the names in the answer. Anything about mail, calendars, contacts, accounts or privacy is refused: only the person decides about those, on the page. So is input that looks like it holds a key, password or token. Once the person has started, nothing can be changed this way.

`open` starts Counterphase in the background, opens the browser and ends. `tool` uses one of the tools of `counterphase mcp` from a terminal, for an agent whose session is older than the installation, with one `name: value` on each line of input.

### Security

- Binds to `127.0.0.1` only, with exact `Host` and `Origin` checks and no CORS.
- The opened link holds a code that works once within five minutes. The page swaps it for a token for this run, kept in that tab. Every API request needs the token, and writes also need a same-origin `Origin`.
- Feed content is reduced to plain text with http/https links. XML that declares entities is refused.
- Feed requests and every redirect are refused if the host resolves to a loopback, link-local, private or reserved address. Size, time and redirect limits apply. System proxy settings are not used.
- Detecting an AI tool means finding its executable and running `--version`. No login or credential file is read.
- Claude Code runs unmodified with its tools, MCP servers, plugins, hooks and project instructions off, in an empty folder, with the article text on stdin. A wall of the system also keeps Claude Code and Codex from personal files, from writing anything but their own sign-in, and from every address but those of their maker. On macOS it also forbids starting other programs. Counterphase stops it if it reports any tool.

### Linux

Claude Code and Codex run behind a wall made with [bubblewrap](https://github.com/containers/bubblewrap). Counterphase builds it once around a harmless program before it offers them. Where that fails it says why, and never starts them without it. Tested on Ubuntu 26.04 (x64), except with a real sign-in. What they need, read on 14 December 2026:

| | |
| --- | --- |
| **Debian, Ubuntu** | `sudo apt install bubblewrap` |
| **Fedora** | `sudo dnf install bubblewrap` |
| **Ubuntu 24.04** | Also the AppArmor profile `bwrap-userns-restrict`. [OpenAI describes how](https://developers.openai.com/codex/concepts/sandboxing), and [so does Anthropic](https://code.claude.com/docs/en/sandbox-troubleshooting). Ubuntu 25.04 and later bring it |

- The program sees the libraries it needs, certificates, itself, its sign-in and an empty folder. Codex also sees its own settings folder, without your settings, notes and chats. There is no shell, `git` or `curl`, and no network. The only way out is a door of Counterphase to the maker of the program.
- Linux can't simply forbid starting programs, as macOS does. What is there to start is what comes with Claude Code or Codex, and Node, which carries the connections. It all stays behind the same wall.
- Claude Code gets an empty settings folder that goes away, with your real sign-in in it. Nothing else of `~/.claude` can be read or changed, and it does not matter whether your settings are links.
- Codex can renew its sign-in only in the real folder, so it gets that one. What is in it can't be changed, except the sign-in and a few small notes of Codex to itself. To protect settings that do not exist, Counterphase makes them once, empty, in `~/.codex`, and leaves them there. If one of them is a link to another place, as with some collections of dotfiles, Counterphase refuses. Known gap: Codex could make a new file there under a name that Counterphase does not know.
- If you change one of these files while a question runs, that question ends.
- Mail, calendars and keys need a desktop keyring and the command `secret-tool`. Without them, Setup says at the start what can’t be added and what still works.

### Windows with WSL

On Windows, run the Linux version of Counterphase in Windows Subsystem for Linux (WSL), and use it in your Windows browser. This has not been tried on a real WSL yet.

1. In PowerShell, run as administrator: `wsl --install` ([Microsoft’s instructions](https://learn.microsoft.com/windows/wsl/install)). Restart if asked, then open **Ubuntu** and choose a user name and password.
2. In Ubuntu, install [Node](https://nodejs.org/en/download) 24.24 or later.
3. Put the Counterphase source in your Linux home folder, not under `/mnt/c`. There is no official download yet.
4. In the source folder, run `node web/counterphase.mjs setup`. It opens your Windows browser. If it can’t, it prints a link: open it in your Windows browser.

To open it again, start Ubuntu and run `node web/counterphase.mjs open`. Both `127.0.0.1` and `localhost` work: the server sends `localhost` on to `127.0.0.1`.

Passwords and keys: a new WSL system has no keyring, so Counterphase keeps them in **Windows Credential Manager**, through Windows PowerShell. This needs WSL interop, which is on unless you turned it off. If you set up a desktop keyring in Ubuntu, Counterphase uses that instead.

- To see them, open **Credential Manager** in Windows and choose **Windows Credentials**. Their names start with `Counterphase/`.
- Any program that runs as your Windows user can read them, including programs in your other WSL systems.
- They stay on this computer. Copying your WSL system or your data folder to another computer does not copy them.

What does not work yet:

- **Running after you close Ubuntu.** WSL usually stops a little while after you close its last window, and Counterphase stops with it.
- **Start at login** (`service install`) is not offered.
- **Claude Code and Codex** have to be installed inside Ubuntu, with `bubblewrap` (see [Linux](#linux)). This has not been tried.
- **Ollama and LM Studio** running in Windows may not be reached from Ubuntu.

### Modules

`server/setup-engine.mjs` holds the rules of first use without any user interface. `counterphase suggest` and the page (`server/modules/start`, `src/places/start`) both use it. `feed-store.mjs`, `refresher.mjs`, `safe-fetch.mjs`, `feed-parser.mjs` and `live-server.mjs` do not depend on setup.

## Try the local plugin

Use Node 24.24+ on the machine that will open the browser. From the repository root, choose one installation route. No Mac app, npm install, account or API key is needed.

**Claude Code**

```sh
claude plugin install counterphase-web --marketplace "$PWD" && claude "Set up Counterphase"
```

**Codex**

For a signed release use the [kit installer](../README.md#codex). For this source checkout run the following commands, then start a fresh Codex session.

```sh
codex plugin marketplace add "$PWD"
codex plugin add counterphase-web@counterphase-local
```

**Gemini CLI**

```sh
gemini extensions install ./web
```

Review the folder trust request. Open a new Gemini CLI session to use the bundled skill.

**Antigravity**

```sh
agy plugin validate --strict ./web
agy plugin install ./web
```

Start a fresh session and say "Set up Counterphase" for real feeds. For the demo, ask this.

> Use Counterphase to build me a morning feed with Today, Reading and Mail in Mocha. Highlight design and architecture.

For the demo, the agent launches a local browser preview using sample content. Review the changes and choose **Apply changes** or **Cancel**. The preview uses the bundled skill and a local Node process. It grants no account access and sets up no background sync. These packages are for local installation and have no public marketplace listing.

## What works today

| | Content | Status | Needs |
| --- | --- | --- | --- |
| **Real feeds** | Public feeds you choose | Available from this repository, tested on macOS only | Node.js and a browser |
| **Local demo** | Sample items only | Available from this repository | Node.js and a browser |
| **Mac live reader** | Your own Brief, Mail and Reading, read-only | Not in a released Mac app yet | A development build of Counterphase for Mac, on the same Mac |
| **iPhone pairing** | The iPhone app, connected to your Mac | No iPhone app yet | Nothing to set up |

These are separate things. The demo never connects to your Mac or iPhone. Pairing an iPhone uses neither the demo nor the live reader.

## Component discovery

Run `node web/components.mjs` for JSON describing each client, its `availability` (`available` or `unreleased`), requirements and supported sections. With a web target and ordered sections it prints a validated proposal. It never opens a browser or reads account data.

```sh
node web/components.mjs demo today reading mail --theme mocha | node web/propose-layout.mjs --stdin
node web/components.mjs live today mail
```

The `live` target is for development builds of the Mac app. Review live proposals in the connected reader in Settings under Layout from your agent. Live changes last for that session. iPhone discovery provides pairing guidance only. Layout selection controls visible sections, independently of account or content permissions.

## Highlights

- **Inspired by the Mac UI**: uses Counterphase's exact `PaletteTokens` (`Light`, `Black`, `Mocha`, `Graphite`), quiet sidebar with tinted icon tiles, violet Counterphase-voice summary callouts, lifted "Matters now" rows, blue selection ring, and calm bottom shortcut bar.
- **Responsive desktop + mobile**: three-pane split (`Sidebar | Feed | Detail`) on desktop, collapsing cleanly to a bottom navigation bar + slide-over detail sheet on narrow viewports (`<= 900px`).
- **Four sources + Today + Saved**: unified **Today** briefing alongside **Mail**, **Reading**, **Podcasts**, **Notes**, and **Saved** views.
- **Your content. Your algorithm.**: set up to 6 local topic interests in a compact Today control to surface matching items below **Pinned** and **Matters now** using deterministic, zero-network matching with precise **Why this?** explanations and reversible remove/reset. Demo interests persist separately in `localStorage`; imported snapshot interests stay strictly session-only in memory and clear on exit or re-import without mutating imported content.
- **Settings, Modules & layout** is where you show, hide and reorder the places and choose the colours. Demo preferences stay in this browser. Live reader preferences clear on disconnect. In the demo and the live reader, Layout from your agent is there to review a JSON proposal.
- **Reversible verbs & Undo**: Done (`E`), Later (`L`), Save (`S`), Pin (`P`), per-item notes (`N`), and new local notes — every mutation supports Undo (`Z` / `⌘Z`) with a toast button and persists locally in `localStorage`.
- **Replaceable adapter boundary**: all data flows through the `DataAdapter` contract (`src/adapter/contract.js`). The default `createDemoAdapter()` (`src/adapter/demoAdapter.js`) serves explicit synthetic fixtures (`src/data/demoFixtures.js`) with zero external services and no fake live connections.
- **Opt-in local snapshot import (read-only, in memory)**: click **Import snapshot** to pick a local Counterphase JSON snapshot via the browser File API (`counterphase-snapshot-1` bundles from `CounterphaseSync.LocalSnapshotExport`, or standalone `BriefSnapshot`, `MailSnapshot`, and `ReadingSnapshot` JSON files). Imported snapshots are validated, sanitised, kept strictly in browser memory (never written to `localStorage` or any network), isolate local demo actions, and provide a clear **Return to demo** exit without overwriting demo state.
- **Local live reader (`web/live-reader.mjs`, not in a released Mac app yet)**: a separate zero-dependency Node command that reads `{"format":"counterphase-local-reader-1","port":number,"token":"base64url-without-padding"}` strictly via bounded stdin (for example `pbpaste | node web/live-reader.mjs`), fetches `GET http://127.0.0.1:<port>/v1/snapshot` locally with `Authorization: Bearer <token>` (no `Origin`, no redirects, 5 MiB / 10 s limits), and opens the read-only snapshot view on a fresh `127.0.0.1` ephemeral port protected by an independent random tab capability passed once in the URL fragment (`#cap=...`, stripped immediately on load) and sent via `X-Counterphase-Reader-Cap`. Refreshes every 60 seconds while the tab is visible, preserves selection/filter/session topics, writes nothing to browser storage or logs, and clears the view on Disconnect or when a refresh detects access loss.

## Ask

With `counterphase serve` and an AI, you can ask about what is on the screen (`A`), or type a question in Find (`G`). Ask reads through the agents' door, so private items and accounts with No AI are not there for it, also when you have them open. It can open, filter, save, archive, put off, highlight, write notes and add reminders. Each change has Undo and stands in Recently changed as done by Ask. More than ten items, deleting and a lasting rule wait for your click, and your agent has no way to press it.

With Claude Code, the program runs behind a wall with only the tools of Ask: no shell, no files, no web, no settings or sessions of its own. It can read what it remembers about you, until you switch that off. An AI with a key, a local model and Codex get the same tools step by step, without memory. Answers are plain text. They load nothing, and only links that already stand in an item can be opened.

Counterphase keeps the last 300 conversations. One is deleted as soon as something in it becomes private. What you ask, and what your agent reads for it, is sent to the cloud, unless you use a local AI.

`node tests/ask-set-real.mjs` tries a real model on invented mail and articles, also hostile ones.

## Find and Trending

With `counterphase serve`, Find (`G`) looks through the feed, mail on this computer, the calendar, reminders, notes, highlights and what you opened in the last year. It forgives typing errors, and knows "from", a kind and a time. For a question that describes something, your AI then looks further. It gets only what it may see: never notes, reminders, highlights or anything private.

Trending counts which words several of your sources start to use. Your AI then says whether that is one real subject, and names it. Without an AI there is no Trending.

`node tests/search-set-real.mjs` and `node tests/trending-set-real.mjs` try a real model on invented questions and headlines. `npm test` uses its recorded answers.

## Dictation

With `counterphase serve` every text field has a microphone, also with ⌥D. Speech is recognised on this computer with a model that is fetched once, 682 MB, when you ask for it. See [docs/dictation.md](../docs/dictation.md).

## Run locally

```bash
node web/serve.mjs
# Open http://127.0.0.1:4173
```

Any static file server rooted at `web/` works as well (for example `python3 -m http.server --directory web 4173`).

## Run tests

```bash
node --test web/tests/*.test.mjs
```

Codex and Antigravity copy the whole plugin folder, including `tests/`, and neither offers a documented way to leave files out. In an installed copy, the few tests that need repository fixtures (sync goldens and the marketplace file) are skipped with a reason. In the repository they always run.

## Local live reader (`web/live-reader.mjs`)

**Not in a released Mac app yet.** This needs a development build of Counterphase for Mac. To try Counterphase without one, use the local demo above.

On the same Mac, open Settings → Privacy & Storage → Local live web reader. Choose **Start local live reader**, then **Copy connection details**. Within 60 seconds run the following from the repository root. Keep the clipboard contents and any printed tab URL private.

```bash
pbpaste | node web/live-reader.mjs
# Or print the one-time tab URL without launching a browser:
pbpaste | node web/live-reader.mjs --no-open
```

Before printing a URL or opening a browser, the command reads the Mac reader once (10-second limit). If access has expired, the token was rotated or the Mac session has stopped, it prints the reason and the reconnect steps to stderr and exits with code 3. It prints no URL and opens no browser. The command discards the check response. The first tab request reads from the Mac again so a token rotation or session stop takes effect immediately.

Security and privacy boundaries:

- **Stdin-only credentials**: accepts `{"format":"counterphase-local-reader-1","port":<port>,"token":"<base64url-without-padding>"}` strictly via bounded stdin (4 KiB max). Command-line token/port/file flags are refused; the upstream token is never logged, persisted, or passed to the browser.
- **Strict loopback upstream fetch**: requests `GET http://127.0.0.1:<port>/v1/snapshot` with `Authorization: Bearer <token>`, no `Origin` header, no redirects, a 5 MiB response cap, a 10-second timeout, and full `parseCounterphaseSnapshot` validation before forwarding.
- **Isolated ephemeral UI origin & tab capability**: serves the UI on a fresh `127.0.0.1` ephemeral port with exact `Host` and `Origin`/`Sec-Fetch-Site` enforcement, no CORS headers, `Cache-Control: no-store`, and `connect-src 'self'` strictly for the live session (demo `index.html` keeps `connect-src 'none'` unchanged). Reader data endpoints require an independent CSPRNG tab capability delivered once via `#cap=...` (cleared immediately with `history.replaceState`) and sent via `X-Counterphase-Reader-Cap`.
- **In-memory read-only UX**: reuses the read-only snapshot validator and view with only the supported live sections (**Today**, **Mail**, **Reading**), refreshes every 60 seconds only while visible, lets users choose/order live sections via native controls or optionally review a validated `counterphase-web-config-1` JSON proposal (strictly in memory, no data sent to an agent), preserves session layout/selection/filter/theme/topics across refreshes, writes zero data to browser storage or logs, and clears all content, temporary settings, and drafts on Disconnect. Stopping the Mac session blocks further reads. Previously displayed content remains until the next refresh detects the change, which may take longer in a hidden tab.

## Local-agent layout customisation (`counterphase-web-config-1`)

A local agent (such as Claude Code, Codex, or Hermes) can generate a versioned JSON layout proposal for the web demo without touching private user data:

- **Machine-readable catalogue**: `web/customization/catalogue.json`
- **Ready-to-use example**: `web/customization/example.json`
- **Strict allowlisted fields**:
  - `format`: `"counterphase-web-config-1"` (required)
  - `version`: `1` (required integer)
  - `title` (optional string, <= 60 chars) and `summary` (optional string, <= 160 chars) shown during review
  - `sections` (optional non-empty array of unique IDs from `today`, `mail`, `reading`, `podcast`, `note`, `saved`): selects and orders sidebar and mobile navigation; visible sections receive sequential `1`–`N` keyboard shortcuts and active-route fallback if the current section is hidden
  - `theme` (optional): one of `computer` (light or dark as the device), `light`, `paper`, `black`, `mocha`, `graphite`
  - `interests` (optional array of up to 6 unique topic strings, <= 40 chars each; pass `[]` to clear)
- At least one of `sections`, `theme`, or `interests` must be supplied. Unknown fields, prototype-pollution keys, invalid IDs, duplicates, and payloads over 16 KiB are rejected.
- Omitting an optional setting (`sections`, `theme`, or `interests`) leaves that setting unchanged.
- **Launch directly for review (no copy/paste)**:
  ```bash
  # From an explicit JSON file
  node web/propose-layout.mjs --file web/customization/example.json

  # Or piped directly from stdin (no file written to disk)
  cat web/customization/example.json | node web/propose-layout.mjs --stdin

  # Print the loopback URL without opening a browser (or pick any free port with --port 0)
  node web/propose-layout.mjs --file web/customization/example.json --port 0 --no-open
  ```
  `web/propose-layout.mjs` validates the JSON strictly before starting the reused loopback-only server (`127.0.0.1`), serves only allowlisted web assets plus the validated proposal strictly in memory (zero config written to disk, zero arbitrary file access over HTTP, zero personal data in the URL, and the normal offline CSP `connect-src 'none'` preserved), and opens `http://127.0.0.1:<port>/` directly on the review diff with **Apply changes** and **Cancel**. Nothing is auto-applied.
- **Manual review** is available in Settings under Layout from your agent. Paste the proposal or open a JSON file, review the changes, then apply or cancel.
- **Snapshot isolation**: layout customisation and CLI-staged proposals are disabled in imported snapshot mode; demo custom sections and interests never leak into snapshot mode, and theme/interest changes during a snapshot session stay strictly in memory with zero `localStorage` or `sessionStorage` writes.

### Short example agent prompt

```text
Read web/customization/catalogue.json and propose a calm morning reading layout for the Counterphase web demo (put Reading and Today first, use Mocha, and surface "quiet software" and "design"). Output valid counterphase-web-config-1 JSON and launch it for my review by piping it to `node web/propose-layout.mjs --stdin` (do not write any config file to disk or edit app code).
```

## Replacing the demo adapter

Implement the four-method `DataAdapter` contract in `src/adapter/contract.js` (`getInfo`, `load`, `saveItems`, `reset`) and pass it to `createStore(customAdapter)` in `src/main.js`.

## Known limitations

- **Local snapshot import is opt-in and read-only**: the browser reads only a user-selected JSON snapshot via the File API, keeps it strictly in memory (cleared on reload or **Return to demo**), and pauses local demo triage/note edits while viewing a snapshot. Encrypted `CounterphaseSync` envelopes and keyrings are intentionally refused (keys stay on your Mac), and `counterphase-export-1` settings/write-log files contain no mail or reading items.
- **Live content only in `counterphase serve`**: the demo and an imported snapshot connect to nothing. The local live reader (`web/live-reader.mjs`) is strictly loopback-only (`127.0.0.1`) and read-only, refreshing snapshots from a running Counterphase Mac local reader on the same machine.
Closing or reloading the live tab clears its view and requests disconnection. A failed refresh also ends the session. The local bridge stops after 30 minutes at most. Start a new session to reconnect.
- **Simulated podcast playback**: in demo mode, the podcast player advances a local timer and lets you seek/scrub via chapters and transcript cues, without streaming remote audio.
- **Demo persistence is single-browser only**: demo triage changes and demo notes persist to `localStorage` on the current device only (with a Reset button in demo mode to restore clean synthetic fixtures). Imported snapshots never touch `localStorage`.
- **Mail is plain text**: no attachments, formatting, signatures, forwarding or sending later. Suggested replies are text to copy into your own reply.
- Layout proposals cover existing sections, themes and Today interests. Direct launch opens the demo only. The live reader accepts manual proposals for Today, Mail and Reading. Offline snapshot layouts stay fixed.

## Read a snapshot from the Mac app

On a build with web export, open Settings → Privacy & Storage → Your data → Export for web reader. Check the category counts and save the unencrypted JSON file to a private folder. The regular settings export is a different format.

In the web client choose Import snapshot and select that file. The snapshot includes up to 500 items or 5 MiB of Brief, Mail and Reading metadata. Links with credentials, query strings or fragments are omitted. The file can contain sensitive titles, summaries, locations and links. Return to demo clears the reader session. Delete the saved file separately when you are finished. Export again to refresh the content.
