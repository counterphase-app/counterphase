# Agents: attention first

Counterphase's Agents tab and Brief put the agents that need you first. When an agent waits for approval, or its last message asks you something, its own question shows in a **Needs you** card at the top of Agents and as **Agents need you** near the top of the Brief, with **Open** (brings its app forward) and **Dismiss**.

Decided by the owner on 3 December 2026: the Agents view now uses message text. It shows the agent's question word for word, and a model summarises each session's latest log.

## Where a question comes from

| Agent | What Counterphase reads | What counts as "needs you" |
|---|---|---|
| T3 Code | `~/.t3/userdata/statev2.sqlite`, read-only | A pending request (its question or approval prompt), or a finished turn whose last message asks something |
| Claude Code | `~/.claude/sessions/*.json` and the last 64 KB of each live session's transcript | Waiting at a tool step, or a finished turn whose last message asks something |
| Codex | `~/.codex/state_5.sqlite` and the last 64 KB of each open thread's rollout | A finished turn whose last message asks something |
| Any agent | `counterphase-agent ask` (below) | Whatever it asks |

A message "asks" only when its final paragraph contains a question: a line ending in `?` (question marks inside links don't count), or wording such as "Should I…", "Do you want…" or "Please confirm…". A question in the middle of a finished report does not count. Questions are trimmed to 400 characters.

Hooks are more reliable than reading files, because the agent says it is waiting at the moment it starts waiting.

## Wiring the hooks

**Settings → Agents → Set up** (or `counterphase-agent install claude-code|codex|antigravity`) writes these for you. The same snippets are under **Edit** on the Claude Code, Codex and Antigravity CLI rows in **Settings → Agents**, with copy buttons for pasting by hand.

### Antigravity CLI (`agy`): `~/.gemini/config/hooks.json`

Antigravity CLI names each set of hooks at the top level of its `hooks.json`. Counterphase owns one entry, `"counterphase"`, and never touches the others; its config sits in `~/.gemini/antigravity-cli/counterphase-agent.json`. A session opening sends `idle`, each prompt (`PreInvocation`) sends `working`, and a finished turn (`Stop`) sends `ask --if-question` (a real question, or else idle). Like the others, it never hooks every tool step.

```json
{
  "counterphase": {
    "SessionStart":  [{ "hooks": [{ "type": "command", "command": "'~/.counterphase/bin/counterphase-agent' status idle --agent antigravity --from-hook --quiet || true" }] }],
    "PreInvocation": [{ "hooks": [{ "type": "command", "command": "'~/.counterphase/bin/counterphase-agent' status working --agent antigravity --from-hook --quiet || true" }] }],
    "Stop":          [{ "hooks": [{ "type": "command", "command": "'~/.counterphase/bin/counterphase-agent' ask --agent antigravity --from-hook --if-question --quiet || true" }] }]
  }
}
```

### Claude Code: `~/.claude/settings.json`

```json
{
  "hooks": {
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "'~/.counterphase/bin/counterphase-agent' status working --agent claude-code --from-hook --quiet || true" }] }],
    "Notification":     [{ "hooks": [{ "type": "command", "command": "'~/.counterphase/bin/counterphase-agent' ask --agent claude-code --from-hook --quiet || true" }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "'~/.counterphase/bin/counterphase-agent' ask --agent claude-code --from-hook --if-question --quiet || true" }] }]
  }
}
```

(The real snippet uses the full path to your home folder.)

- **Notification**: a permission prompt is passed on in Claude's own words ("Claude needs your permission to use Bash"). An `idle_prompt` (waiting for your next message) counts as a finished turn, so it is treated like Stop.
- **Stop**: the helper reads only the end of the transcript named in the hook's `transcript_path`. If the last assistant message asks something, it becomes a question. Otherwise the session is reported as idle.

### Codex: `~/.codex/hooks.json`

The same three moments: `UserPromptSubmit` (working), `PermissionRequest` (`ask --from-hook`) and `Stop` (`ask --from-hook --if-question`).

### Codex: `notify` in `~/.codex/config.toml`

If you use `notify` instead of hooks, add this at the top level of the file. Codex passes the finished turn as a JSON argument, and the helper reads its `last-assistant-message`:

```toml
notify = ["/Users/you/.counterphase/bin/counterphase-agent", "ask", "--agent", "codex", "--from-hook", "--if-question", "--quiet"]
```

### Any agent, by hand

```sh
counterphase-agent ask "CSV or JSON for the export?" --agent garden-bot
counterphase-agent ask "Ship it today?" --agent garden-bot --option yes=Yes --option no=No
```

A question with two or more options becomes a question post that you answer in Counterphase. Without options, it waits under Needs you until you Open, Dismiss or Mark done, or until the agent does more.

## What travels in an envelope

`ask` and `status` envelopes (`counterphase.envelope/1`) can now include:

- `session`
- `project`: the repository name, worked out by the helper from the worktree's `.git` file
- `branch`
- `folder`: the working folder's own name, such as a T3 worktree's `t3-…`. It is never shown; it is used to match a session to its T3 Code thread.
- `host`: the bundle id of the app the agent runs in, found from the helper's parent processes

The helper is not sandboxed, so it can work all of this out. Set `COUNTERPHASE_HOST=""` to send no host. Signatures are unchanged: HMAC over the canonical bytes, covering the new fields.

A `hello` may also say what kind of agent it is: `"kind": "coding"` or `"kind": "personal"` (3 December 2026). Only a hello may carry it. Claude Code and Codex are always coding agents, and Hermes is always a personal agent, whatever a hello says. Other agents use what their hello said; if it said nothing, a known coding id (Cursor, T3 Code and the like) counts as coding and anything else as personal. Coding agents are never paired as personal agents. Their questions show under Needs you and their updates under Recent. Only personal agents get a card under Personal agents.

## Names, status and helpers

- **Names.** A T3 Code thread uses its title. A Claude Code session uses its latest `summary` record, then its custom title. Failing those, the summaries model writes a short title from the opening prompt; it runs once per session and the result is cached. Codex uses its thread title. The second line shows the repository and branch. A worktree's hash name is never shown.
- **Status.** Each row shows one plain line: the summaries model's summary of the last ~40 log lines. It is rewritten only when the log changed, and at most once every two minutes per session. In between, the previous summary shows for up to five minutes, then the last log line. It uses the same consent as every other summary: with AI off, only the last line shows. The cache is kept in the `setting` table as `agents.summaries`.
- **Helpers.** T3 Code subagent threads (`lineage.parentThreadId`) and Claude Code's own subagents (`projects/<dir>/<session>/subagents/agent-*.meta.json`) sit under their parent behind a line such as "3 helpers: 2 working, 1 done". A helper that needs you also appears under Needs you, naming its parent chat ("in Ship the reader fix").
- **Folding.** A Claude Code or Codex session working in a T3 Code thread's worktree is shown as that thread. If T3 Code's state was read, a session T3 Code hosts without a matching thread is left out, rather than shown under a machine name.

## Open

Open brings the app that hosts the agent to the front:

- T3 Code. It has no link to a single chat yet, so it opens on its own window.
- Claude or Codex, for sessions in their own apps.
- For a command-line session, the terminal that owns its process (found from its parent processes). Failing that, the first open terminal (Ghostty, iTerm, Warp or Terminal), and failing that, Terminal.

It uses NSWorkspace only, with no AppleScript.
