# Tasks and projects from agents

Counterphase is the one home of the tasks and projects that agents report. The Brief shows them. The code is in `web/server/modules/work/`, with tests in `web/tests/server-work*.test.mjs`.

## The yes of the person

- Off at first. The first Brief asks, beside mail and a calendar. One yes approves the agent and switches this on. “Not now” stores nothing. Later it is the switch in Settings, under Brief.
- While it is off, an agent can store or read nothing here, and hears that once. What was there stays.

## The start of a conversation

- Both plugins have a `SessionStart` hook (`hooks/hooks.json`) for Claude Code and Codex. It runs `counterphase session-start`, which prints at most 15 lines: what the person changed, today, projects with their next step. The words of others stand between two markers.
- It never introduces an agent: without a key file of its own, an approval or the switch it prints nothing. It ends 450 ms after its start, whatever happens.
- Codex asks the person first whether the hook may run (`/hooks`).
- Agents that miss the hook have the instructions of the tools and the skill.

## A Markdown list

- The person can name a Markdown file in Settings. Counterphase reads it again whenever it changes, and **never writes in it**. Tasks with `today:YYYY-MM-DD#n` or `week:YYYY-MM-DD` are shown.
- Sections that the person closes (at first Work and Health) read “Private task” everywhere, also for the agent. Its line number and the path tell that agent which line is meant.
- A heading counts however it is written: underlined, indented, numbered, bold or with an emoji. What could be a heading and is not understood closes everything up to the next clear heading, and Settings says how many tasks that closed. A heading also closes the ones below it in rank.
- The words of the list are never stored. What is kept of a tick is which line it was, as marks that nobody can read back.
- A tick is a numbered change for the one agent that the person chose for the list. That agent changes the file and confirms. Until then the page says “waiting for update”. When the person chooses another agent, what waits goes to that one. After seven days the page says that it was not told, and the tick stays until the list has it.
- A tick stays with its own line when the list changes. With the same words more than once, and no certainty which one it was, it counts for none of them, and the Brief says so.
- The list is read after the server has started. One of more than 2 MB or 5000 tasks is not read.
- `markdown-list.mjs` imports nothing, so that another program can use it as it is.

## Sending

- Two tools, in MCP and as `counterphase tool <name>`: `update_work` writes and `list_work` reads. Only an agent with its own key that the person approved and did not mute can use them (`docs/agent-keys.md`). Ask and the iPhone never get them.
- Entry by entry. The agent chooses an `id` and repeats it. What a call leaves out stays as it is. Removing is said explicitly.
- Every entry has a `revision`. A change names the one that the agent saw. With an older one, only that entry is refused, and the answer has how it is now. So an old conversation can't bring a finished task back.
- A call with something that is not right in it stores nothing, and says what to change.
- What an agent only noticed has the state `proposed`. The person keeps or drops it. At most ten can wait. What was dropped or removed can't come back with the same id, also after the agent was removed and let in again: of each agent the last 2000 of these ids are kept.
- One agent can have 300 tasks and 60 projects, with those that it finished in the last 24 hours. The Brief shows twenty of a group, and how many more there are.
- `list_work` gives at most 120 of each kind and 100 changes. It says what it left out, and `from` gives the rest.
- Characters that nobody sees are taken out of every text, and an id can't have them.
- An agent changes only its own entries. It reads those of others only when the person opened the lists to agents (off at first), without ids.

## What the person changes

- It counts at once. It is also kept beside what the agent said, with a number, until the agent confirms that number or seven days are over. `list_work` and `update_work` give these changes first.
- “Today” is a day in the person's time zone. What is left over after midnight stays where it was until the person moves it. A press on “Today” is for the day that the page showed, also when the server hears it later. Closing the page with something unsaved asks first.
- Every change has an Undo, also under “Recently changed”.
- When the person removes an agent, its entries become the person's, or go too.

## Keeping

The table `work` is in the backups, the export and “delete everything”. What is done stays a year. Of what the person removed only the id stays after 30 days. A restore does not bring back what was removed since, or a change that was confirmed since. Every entry then gets a revision that was never used, so that no conversation from before can change it.

In the command, entries are plain lines:

```
task water-plants
revision: 2
state: done
project garden
next: Buy seeds
confirm: 12, 13
```

An open page sees within about a second what an agent sends. It waits at `/api/layout/wait`, the one request that stays open for this: `news` there counts how often an agent came or sent something.
