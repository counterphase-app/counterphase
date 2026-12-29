# Agent replies 1: the T3 Code reply spike

4 December 2026. Slice 1 of the agent questions work (decisions in MEMORY.md, 2026-12-04 "Agent questions decisions"; design in docs/proposals/2026-12-04-agent-questions-fable.md). Tested live against T3 Code 0.1.13 on the owner's Mac, on three throwaway chats in a throwaway project ("Counterphase spike (throwaway)"), each asking a synthetic question written for the test. No real chat was answered. The client used is the production code, `Packages/ToplineKit/Sources/CounterphaseUI/Agents/T3Reply.swift`, compiled into a small harness.

## The protocol

1. **Port.** `~/.t3/userdata/server-runtime.json` names `port` and `origin` (`http://127.0.0.1:<port>`). Read it at send time; it changes when T3 Code restarts. Counterphase only ever connects to `127.0.0.1`.
2. **Ticket.** `POST /api/auth/websocket-ticket/rpc` with `Authorization: Bearer <token>` returns `{ticket, expiresAt}`. A revoked or wrong token gets 401.
3. **Socket.** `ws://127.0.0.1:<port>/ws?orchestrationProtocol=2&wsTicket=<ticket>`. Without `orchestrationProtocol=2` the server answers 426.
4. **Request.** Effect RPC as JSON text frames:
   `{"_tag":"Request","id":"1","tag":"orchestration.dispatchCommand","headers":[],"payload":{"type":"runtime-request.respond","commandId":"counterphase:<uuid>","threadId":"<thread>","requestId":"<runtime_request_id>","answers":{"<question id>": "<label or own words>" | ["<label>", …]}}}`
5. **Reply.** `{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success","value":{"sequence":n}}}` when taken. A failure carries T3 Code's reason in the cause: `Runtime request … was not found.`, `Runtime request … is resolved.`

Question ids are the `questions[].id` of the turn item (for Claude Code questions they equal the question text). A single choice is a string, a multi-select an array of labels, free text a string.

## What was proved

| Case | Result |
|---|---|
| A single-choice answer ("Orange") | `accepted`; the request row turned `resolved` within a second; the agent's next message used the answer. |
| The same answer again | `gone` (`… is resolved.`). T3 Code refuses a second answer itself. |
| A request id that does not exist | `gone` (`… was not found.`). |
| Two questions, free text for one and two labels for a multi-select | `accepted`; the stored `questionAnswer.answers` held the string and the array as sent. |
| **Only one of two questions answered** | **`accepted`.** For a live request T3 Code does not check that every question has an answer (it checks only for queued, message-style requests); the agent saw "no answer" for the other. Counterphase must keep Send off until every question has an answer. |
| T3 Code not running (no runtime file) | `notRunning`, nothing sent. |
| A wrong token, then the spike token after `t3 auth session revoke` | `unauthorised` at the ticket step, nothing sent. |

Not tried: approvals (they stay in T3 Code for this release), secret requests (never answered from Counterphase), a timeout after sending (`unclear`: the card re-reads the request before allowing another try), and Hermes (its reply uses the Runs API connection that exists).

## The key

- `~/.t3/bin/t3 auth session issue --scope orchestration:read --scope orchestration:operate --ttl 30d --label Counterphase --token-only` issues a bearer token. No password or T3 Code window is needed; it runs as the owner in a terminal.
- `orchestration:operate` is the smallest scope that can answer. It also allows sending messages and starting chats; Counterphase sends only `runtime-request.respond` with `answers`.
- `t3 auth session list` shows it without the token; `t3 auth session revoke <id>` ends it.
- The sandboxed app cannot run `t3` itself, so the owner issues the key and pastes it into Settings → Agents → T3 Code → Allow replies. Counterphase keeps it in the Keychain and never shows or logs it. Turning Allow replies off forgets it.

## Leftovers

The throwaway project and its three chats could not be removed from the command line (`t3 project remove` refuses a project that has chats). The owner can remove "Counterphase spike (throwaway)" in T3 Code. The spike token was revoked and its file deleted.
