# People module (L2) wiring status

## Wired (L1 + L2 + L3)
1. **Feed author lift in `web/server/modules/ai/order.mjs`**:
   - `people/index.mjs` announces `{ feedLift, detectSingleAuthorFeeds, recordEvidence, addSelfIdentity, effectiveMode, scoreMailSender }` on `store.events` (`'people-changed'`), received by `ai/changes.mjs` and `mail/index.mjs` (no cross-module import).
   - `ai/order.mjs` calls `desk.peopleLift.feedLift(...)` for non-private feed/social items when learning is on, replacing the old creator bonus with author lift above source average (single-author feeds counted once, combined adjustment within ±50), and sets `why` + `whyPersonId` for the person door only (never agents).
   - Cloud ranking prompts (`ai/calls.mjs` + `ai/prompt.mjs` + `mail/sort-prompt.mjs`) never include People names, identities, choices, why-lines or Sent evidence; taste `names` stay local-AI-only (`ai.isLocal`).
2. **L1 Off and Reset learning**:
   - `POST /api/ai/learning/off` persists `ai_state.settings.learningOff` and emits `'learning-changed'`. `people/index.mjs` and `mail/index.mjs` honour it: Off stops People and Sent evidence collection, suppresses People and newsletter reading effects everywhere, and never backfills gaps when turned back on.
   - `POST /api/ai/learning/reset` emits `'learning-reset'`. `people/index.mjs` runs `peopleStore.resetLearning()` (clearing behavioural evidence including Sent evidence while keeping explicit choices) and `mail/index.mjs` resets newsletter reading and advances `learnSince` so old Sent headers are never re-imported.
3. **L3 Mail by person**:
   - Mail account setup offers an unticked choice `"Use 30 days of Sent headers"` (`accountForms.js` / `mailSettings.js`). When ticked on a permitted account, `mail/index.mjs` calls `scanSentHeaders` using `imap.mjs` `fetchHeaders` (`BODY.PEEK[HEADER.FIELDS (...)]` — headers only, never bodies), matches replies locally by reply IDs against permitted incoming mail, skips unverifiable history, and feeds verified matches through `recordEvidence`. When skipped, `learnSince = connectedAt` learns only from future permitted replies/sends.
   - `people/index.mjs` decorates non-private mail items (person door only) with `personScore`, `personTier`, `why`, and `whyPersonId`. `web/src/places/mail/list.js` ranks within each urgency group (`Matters now`, `Still relevant`, `Earlier`) by rules → explicit choices → learnt score → recency without ever moving items across groups.
   - Newsletters in `Worth reading` rank by L4 Focus reading ratios (`mail/learning-state.mjs` + `ai/visits.mjs` → `'mail-visit'`), never by sender importance; the seen/read flag alone earns zero.

## Remaining callers (L4 social / L5 / L6)
- **L4 social**: call `people.api.recordEvidence(identity, kind, at, options)` from Focus reading / social replies (`read-post`, `replied-post`, `follow`, with `sourceId`, `itemId`, `refId`).
