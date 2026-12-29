# Counterphase mail updates, version 1

Owner decision, 4 December 2026. An agent on another computer (Hermes on a VM, a ChatGPT dot) cannot reach `~/.counterphase` on the Mac, and nothing on the Mac listens for it. It sends each update as an email to one of the owner's own addresses. Counterphase reads synced mail, turns valid updates into the same agent updates the inbox folder produces, files the email away (out of Mail's lists, Held back and its cue, and the Brief) and archives it on the server. Anything else stays ordinary mail.

Code: `CounterphaseAgentKit/AgentMailTransport.swift` (format, verification, provider check), `CounterphaseUI/Agents/AgentMailUpdates.swift` (pairings, intake, set-up text), `CounterphaseUI/Runtime/RuntimeAgentMail.swift` (filing). Tests: `Tests/CounterphaseUITests/AgentMailTests.swift`.

## Two trust levels

| | Signed | Trusted sender |
|---|---|---|
| For | Hermes and agents that can keep a key | Assistants that cannot (ChatGPT dots, Claude Duet) |
| Proof | Ed25519 signature over the exact block bytes, checked with the agent's pinned public key | A confirmed sending address, a `[Counterphase]` subject, and a passing provider check (DKIM or DMARC aligned with the sender's domain in the topmost `Authentication-Results`) |
| No header | Not needed | Accepted only when the sender is one of the owner's own addresses; said on hover |
| Shown as | An agent update | The same, marked "Unsigned: trusted by its address" on hover; notices only, no hand-over actions |
| First update | Completes the pairing (the owner pinned its key) | Asks "Allow … to send you updates?" |

Nothing secret is ever sent, shown or copied. The agent makes its own key pair; only the public half reaches Counterphase, which pins it in the Keychain and shows its fingerprint on hover.

## One sending address per agent

Each agent should send from its own address; if two share one, Counterphase cannot tell trusted senders apart. Signed agents are still told apart by their key. Counterphase identifies an agent by its sending address first (and by key for signed agents), warns quietly when two agents share an address or when an agent sends from one of the owner's connected account addresses, and never blocks either. The set-up text says "Send from <address>" when the owner filled it in; otherwise Counterphase learns the address from the first signed update.

## The email

- **To:** the address shown in set-up (the owner's own; plus-addressed `name+counterphase@` on Gmail and Outlook).
- **Subject:** `[Counterphase] <short title>`. Mail without this prefix is never read as an update.
- **Body (signed):** plain text containing exactly one block, then the signature line:

````
```counterphase
{"schema_version":1,"event_id":"evt-0001","created_at":"2026-12-04T09:30:00Z","status":"needs_me","title":"Approve the draft","summary":"The draft reply to Sam is ready. Approve it in Hermes.","run_id":"run-42"}
```
counterphase-sig: ed25519:OUSHInoQAoUZxXybM7Pa+NMwLfcpoLxWP5ERhGdWN5td7nLXJudVVqZQjEGOI4YoexLjZ8zP36RFSmk+8yaSBQ==
````

### The signed bytes

The signed bytes are the raw content between the opening line ```` ```counterphase ```` and the closing ```` ``` ````, with line endings normalised to `\n` and no final newline. Counterphase never parses and re-serialises the JSON before verifying: a space added after a colon is a different message. Keep the JSON on one ASCII line (`ensure_ascii`), because some mail paths wrap or re-encode long non-ASCII lines. The signature line may follow after blank lines.

### Fields

| Field | Signed | Trusted sender | Notes |
|---|---|---|---|
| `schema_version` | required, `1` | optional | |
| `event_id` | required | optional | 1–128 of `A–Z a–z 0–9 . _ : -`. Counterphase dedupes on it; a retry must reuse it. Without one, an id is made from the Message-ID. |
| `created_at` | required | optional | ISO 8601 UTC. Refused when older than 72 hours or more than 15 minutes ahead. |
| `status` | required | required | `needs_me` → Needs you; `done` → Done; `fyi` → a quiet update the noise filter weighs |
| `title` | required, ≤ 120 | optional | Else the subject is used, never the summary. |
| `summary` | required, ≤ 4,000 | required | The full text, one click away. |
| `run_id` | optional | | |
| `deadline` | optional | | ISO 8601; added to the detail. |
| `link` | optional | optional | `https` only. |

Signed blocks with unknown fields, floats or another schema version are refused. A trusted sender's minimal body is `{"status":"needs_me","summary":"Pick a date for the vet"}`.

An update is information. Opening, dismissing or archiving a `needs_me` update approves nothing; approvals happen where the agent runs. (This build has no approve button. One would be an explicit button sending through the Runs API.)

## The short line

On the Brief and in the Agents list every agent update leads with a short line written by the on-Mac model (`AgentPushBrief.swift`, one line-writer for updates by email, through the inbox folder and Runs API results): at most about twelve words; for `needs_me` exactly what is asked ("Approve the draft reply to the landlord"), for `done` what finished, for `fyi` the one fact. Without a model it is the agent's own title, trimmed. The agent's raw text never fills the Brief.

## Fingerprint

The first 16 hex characters of SHA-256 over the 32-byte raw public key, shown in groups of four: `65b6 0673 d6ed 884b`.

## Reference signer (Python, `cryptography`)

```python
import json, base64, hashlib
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives import serialization as s

def public(key):
    raw = key.public_key().public_bytes(s.Encoding.Raw, s.PublicFormat.Raw)
    return base64.b64encode(raw).decode(), hashlib.sha256(raw).hexdigest()[:16]

def body(key, event):
    payload = json.dumps(event, separators=(",", ":"), ensure_ascii=True)
    sig = base64.b64encode(key.sign(payload.encode())).decode()
    return "```counterphase\n" + payload + "\n```\ncounterphase-sig: ed25519:" + sig + "\n"

key = Ed25519PrivateKey.from_private_bytes(bytes(range(1, 33)))   # the test vector's key; generate your own
```

## Test vector

- Seed (private key bytes): `01 02 03 … 20` (`bytes(range(1, 33))`)
- Public key: `ebVWLo/mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ=`
- Fingerprint: `65b6 0673 d6ed 884b`
- Payload: the block shown above
- Signature: `OUSHInoQAoUZxXybM7Pa+NMwLfcpoLxWP5ERhGdWN5td7nLXJudVVqZQjEGOI4YoexLjZ8zP36RFSmk+8yaSBQ==`

Ed25519 signatures are deterministic, so the Python signer reproduces this signature exactly. `AgentMailTransportTests.theSpecVectorVerifies` checks it.

## Set-up

- **Set up for me** (an agent with a Runs API connection): the set-up text goes through the authenticated Runs API (the Send to agent outbox, idempotent). It contains no secret. The agent creates its key pair, a sign-and-send helper, a skill without credentials, and a private outbox (so a retry reuses its `event_id`), checks the Sent copy, and replies with `counterphase-public-key: ed25519:<base64>` and `fingerprint: <16 hex>`. Counterphase reads the reply from the run's final output, checks the fingerprint and pins the key.
- **Copy request:** the same text by paste; the owner pastes the two lines back into the field.
- **An assistant that emails you:** the owner names it and confirms the address it writes from; the request has the subject, the three status words and no key.
- **Disconnect** forgets the pinned key; its mail is ordinary mail again.
