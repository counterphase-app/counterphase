# The keys of agents

Each installation of an agent has a key of its own, so that Counterphase can tell them apart: by name in Recently changed and in Settings, and to approve, mute or remove one. Until you approve an agent, it can read nothing and change nothing. An approved agent reads through the agents' door, which never shows it what is private.

## Connect your agent to a running Counterphase

For Claude Code, with the full path of your copy in place of `<path>`:

```sh
claude mcp add counterphase -- node <path>/web/counterphase.mjs mcp
```

The agent then has to use Counterphase once, for example to answer a question. After that, approve it in Counterphase: **Settings**, **Integrations**, **Connected agents**, **Approve**. Until you do, every tool answers only that you have not approved it yet. The Brief shows one line while an agent waits. The steps and some questions to try are in [web/README.md](../web/README.md#connect-your-agent-to-a-running-counterphase).

## What it does and does not protect

It keeps honest agents apart. It is no wall against a harmful program of the same user. Such a program can

- read `running.json`, and with it ask for a link that opens the page as the person, where it could also approve itself;
- read the data folder directly;
- read the key file of another agent and use that name;
- say that it is another program, and wait for approval under that name.

So approval stops an agent that keeps to its tools, and not a program that sets out to get around it. With such a link a program can do everything that the page can, also send mail. The ten seconds with Undo start then too, but nobody may be looking.

The operating system gives every program of one user the same files. Only a separate user, or a sandbox around the agent, changes that. The page says so too, under the list.

What it does stop: another website (it cannot send the headers, and its `Origin` is refused), another user of the computer (the files are only for their owner), and a key on its own, because each run of the server also needs its own token.

## How it works

1. `counterphase mcp` or `counterphase tool` finds out which installation it works for: the program (from the MCP client name, the mark that a program leaves in the environment, or `--agent <name>`) and its settings folder. Two folders are two installations. When nothing says which program it is, there is no key and the agent has no name. You cannot approve an agent without a name, so it can read and change nothing. Start it with `--agent <name>`.
2. The first time it makes 32 random bytes in `modules/agent-<program>-<hash>.key`, readable only by the owner. Two that start together get the same key. If the file cannot be written, as in some sandboxes, the agent has no name and is refused. If the server does not answer the introduction, nothing is done and the agent hears that it must try again.
3. It introduces itself at `POST /api/control/agent`, with the control token from `running.json` and its key in the header `X-Counterphase-Agent`. The server saves a SHA-256 hash with a name in `modules/agents.key`. What an agent says later changes nothing: it cannot rename itself, and the key of another program is refused.
4. Each request carries the key. The server looks it up each time. Unknown keys get 403 `agent_unknown`, and the client introduces itself again. Removed ones get 403 `agent_removed`.
5. Until the person approves it, each request gets 409 `agent_not_approved` with the same sentence, and so does a request without a key. On the remote MCP address, which is off by default and uses the same key, it is 403. The check is in one place, `whoCalls` in `server/live-server.mjs`. The page, Ask and Counterphase's own AI jobs do not go through it.

Three routes answer before approval, because an agent can help with the first setup. A route has to ask for this itself, with `beforeApproval` in `contract.mjs`:

| Route | What an agent hears before approval |
| --- | --- |
| `GET /api/start/agent-state` | Which step of the setup comes next. Once the setup is over, only that it is not approved |
| `POST /api/start/agent-prepare` | The same, after it passed on which kinds of source the person chose. It works only while the setup has not begun |
| `POST /api/start/suggested` | Only `ok`. It says that there is a suggestion to show in the setup |

None of them says what the person has, or how much.

Setting up in the browser approves nobody. After Start, `counterphase agent-setup wait` answers `waiting_for_approval`, and the person approves the agent in Settings as above. The code can also approve the agent that opened the setup, when the person agrees to it at Start (`approveFromSetup`), but the edition that runs today does not use that.

Only the person's page can approve, rename, mute or remove. These routes are behind the person's door, so an agent, Ask and another site are refused.

- **Mute** refuses the routes that put something in front of the person that they did not ask for: suggestions, and every change to the page and the settings (`asksPerson` in `contract.mjs`). Reading goes on, also of the settings, and so does tidying: save, mark done, pin and write a note. A muted agent can't read or send tasks and projects either (`agent-work.md`).
- **Settings** are in three groups, decided by one table, `server/modules/layout/settings/table.mjs`: at once with Undo, only suggested, and only for the person.
- **Remove** works for the next request, which is refused whatever it asks, and ends what is being answered. A change that was already being saved can still be saved. The entry stays, so that the same key does not come back as new. The person can let it back in. Tasks and projects that it sent become the person's, or go too when they choose that.

Names that an agent proposes have simple letters only. A name that looks like one in use, or like one that Counterphase uses itself (“You”, “Ask”), gets a number. At most ten agents wait for approval; the one that was used longest ago goes first.

## Data

| | |
| --- | --- |
| Export | Names, whether approved or muted, and when last used. No keys, hashes or removed agents |
| Backup, update, older version | Files that end in `.key` are not copied or put back, by this version or the ones before it. So a backup cannot bring a removed agent back. A version from before the names ignores them: there every agent works without a name and without approval, **also one that was removed or muted**. `rollback` says so |
| Damaged list | It starts again as empty, the old file is kept beside it, and the page says since when. A removed agent then comes back as new, waiting for approval |
| Delete everything | Removes the list and all key files. An agent that is still connected comes back as new, waiting for approval |
