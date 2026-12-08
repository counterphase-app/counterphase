# `counterphase.post/1` (2 December 2026)

How a personal agent (Hermes, Muse, a cron script) hands a post to Counterphase. Design: [docs/briefs/counterphase-personal-agents.md](../briefs/counterphase-personal-agents.md). Machine-readable: [skills/counterphase/post.schema.json](../../skills/counterphase/post.schema.json). Agent instructions and helper: [skills/counterphase/](../../skills/counterphase/).

## Folders
- **Posts** (granted read-only in Settings → Agents → Personal agents): `<posts>/<agent>/<anything>.json`, one immutable post per file, at most 65,536 bytes. Write to a hidden temporary name in the same folder and rename (Counterphase skips hidden files). At most the last 300 file names per agent are looked at per scan.
- **counterphase-out** (granted read-write; the only place Counterphase writes): `<out>/<agent>/status.json` and `<out>/<agent>/feedback.jsonl`, each replaced atomically and only when it changed.
- Scans: on launch, on wake, every two minutes while the app runs, and on refresh in the Agents tab.

## Pairing and admission
- Settings → Agents → Personal agents → Add: a name gives an id (`hermes`; lower-case letters, digits, dashes, ≤40) and a key (32 random bytes, shown once as 64 lower-case hex characters, stored in the Keychain as `personal-agent.<id>`). Allowed kinds are ticked per agent; an optional series allowlist.
- A folder under `posts/` with no paired agent is never read; it shows as "New agent wants to post · Allow" in Settings (count of files only). Allow pairs it like Add.
- Revoke takes effect before the next import: files of a revoked agent are never read, including ones already waiting, and its posts leave the Brief and the Agents tab.

## Post
Required: `schema` (`"counterphase.post/1"`), `agent`, `id`, `kind` (`brief` | `alert` | `result` | `question` | `note`), `title` (1–120), `ts`. Optional: `series`, `replaces` (`series-day` or a post id; `series-day` needs `series`), `expires`, `body` (≤4,000), `items` (≤20), `handover_id`, `options` (≤6; a question needs ≥2), `sig`. Unknown fields are rejected.

Item: `key` (required, unique in the post, stable across editions), `title` (required, ≤200), `gist` (≤400), `source` (lower-case word ≤20), `from` (≤120), `time`, `ref` (`message_id` ≤998 and/or `url`, https only), `due`, `hint` (`high` | `normal` | `low`), `suggest` (`reply` | `read` | `pay` | `decide` | `none`), `why` (≤280). Option: `id`, `label` (≤60).

- Ids (`id`, `series`, `key`, option `id`, `handover_id`): `^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$`.
- Times (`ts`, `expires`, `time`): ISO 8601 with a zone, `YYYY-MM-DDThh:mm:ss[.fraction](Z|±hh:mm)`. `due` may also be a bare date (`YYYY-MM-DD`, the end of that local day).
- Lengths count Unicode code points. No numbers anywhere (a number must be an integer, and none is used).
- Body: paragraphs, `-`/`*`/`1.` lists, `**bold**`, `[text](url)`. Anything else is plain text; images keep their alt text only.

## Sanitising
On import, every text field loses zero-width, invisible and bidirectional control characters (U+200B–U+200F, U+202A–U+202E, U+2060–U+206F, U+FEFF, U+00AD and similar), control characters, HTML tags and comments; single-line fields lose line breaks. Links are kept only when https (or one of the app's own schemes `t3code`, `vscode`, `cursor`, `obsidian` in the body), without user names or passwords, and are always shown with their domain. Nothing is fetched on import.

## Signatures
`sig` = Base64 (standard alphabet, padded; 44 characters) of HMAC-SHA256(key bytes, canonical bytes).

Canonical bytes: parse the file as JSON; remove the top-level `sig`; serialise with object keys sorted by Unicode code point, no whitespace between tokens, UTF-8, and strings escaped exactly as Python's `json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)`: `"` → `\"`, `\` → `\\`, U+0008/U+000C/U+000A/U+000D/U+0009 → `\b \f \n \r \t`, other characters below U+0020 → `\u00xx` (lower-case hex), every other character literal (including `/`, U+007F, U+2028). `true`, `false`, `null` as such; integers in decimal; any non-integer number makes the post invalid. The key bytes are the 32 bytes the 64-hex-character key encodes.

A signature is required unless the agent is marked "Local folder, unsigned allowed". A post that carries a `sig` is always checked.

## Import (idempotent by agent and id)
In order of `ts`, so arrival order does not matter:
1. Larger than 64 KB, not JSON, or not matching the schema → **rejected** (reason).
2. `agent` differs from the folder → rejected. Signature missing or wrong → rejected. Kind or series not allowed → rejected.
3. Same `(agent, id)` already imported with the same canonical digest → nothing (a retry). Different content → **rejected** "id … was already used for a different post" (the original stays). A rejected post may be corrected and sent again under the same id.
4. `expires` already past → **expired**.
5. More than the daily limit (default 6 accepted posts per agent per local day of `ts`) → **held** ("N more held").
6. Otherwise **accepted**. `replaces: series-day` keeps only the newest accepted edition of that series on that day; `replaces: <id>` sets that post aside. Items are recorded by `(agent, series, key)`: a changed item is "updated"; dismissals, answers and verdicts stay with the key across editions.

## What reaches the Brief
Only accepted, current, unexpired posts from active agents whose series is not muted, after the reader's mutes (sender, domain, keyword) and dismissals. `question` → Your agents with option buttons until answered or dismissed. `alert` items with a `due` → Today when due today, else To process (more than a day overdue: Agents only). `brief` → one row per series ("Morning messages · 4 · 2 need a reply") only when items survive. `result` with a known `handover_id` → a chip on the originating item; else Agents → Recent. `note` → never. An item whose `ref.message_id` matches mail Counterphase holds merges into that mail ("Reported by Hermes"). Hints and `suggest` never promote or act.

## Receipts
`status.json`:
```json
{"schema": "counterphase.status/1", "agent": "hermes", "app_version": "1.0", "revoked": false,
 "budget": {"daily": 6, "remaining_today": 4, "held_today": 0},
 "posts": [{"id": "parcel-hose-delay-1", "status": "accepted", "ts": "…", "imported": "…", "file": "parcel-hose-delay-1.json"},
           {"id": "p-…", "status": "rejected", "reason": "signature does not match", "ts": "…", "imported": "…", "file": "…"}],
 "note": "accepted means imported, not necessarily shown: Counterphase still filters what reaches the Brief."}
```
The last 50 posts, newest first; `superseded: true` when a newer edition replaced one; `series` when set. A post written but not listed is **queued**.

`feedback.jsonl` (last 500 events, oldest first), one per line: `{"event": "useful" | "not_useful" | "dismissed" | "answered" | "muted", "ts": "…", "series": "…", "item": "…", "post": "…", "option": "…"}`. Only the agent's own ids; never content.
