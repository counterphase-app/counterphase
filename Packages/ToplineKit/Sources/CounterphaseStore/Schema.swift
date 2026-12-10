// Counterphase database, schema v1 and additive migrations. Owner: M2 (changes reviewed by the orchestrator).
// Tables follow docs/briefs/counterphase-mac-app.md §2. Full message text is kept only while a message is in the inbox.

import CounterphaseCore
import GRDB

public enum CounterphaseSchema {
    public static var migrator: DatabaseMigrator {
        var m = DatabaseMigrator()
        m.registerMigration("v1") { db in
            try db.execute(sql: """
                CREATE TABLE message(
                  id INTEGER PRIMARY KEY, mid TEXT UNIQUE NOT NULL, account TEXT NOT NULL, ts INTEGER NOT NULL, hdr_ts INTEGER,
                  from_name TEXT, from_addr TEXT, to_addrs TEXT, cc_addrs TEXT, reply_to TEXT, subject TEXT, in_reply_to TEXT, refs TEXT,
                  list_unsub INTEGER NOT NULL DEFAULT 0, list_id TEXT, precedence TEXT, auto_submitted TEXT, esp INTEGER NOT NULL DEFAULT 0,
                  return_path TEXT, size INTEGER, snippet TEXT);
                CREATE INDEX message_ts ON message(ts);
                CREATE TABLE location(
                  msg_id INTEGER NOT NULL REFERENCES message(id) ON DELETE CASCADE, account TEXT NOT NULL, folder TEXT NOT NULL,
                  role TEXT NOT NULL, uidvalidity INTEGER NOT NULL, uid INTEGER NOT NULL, flags TEXT NOT NULL DEFAULT '',
                  PRIMARY KEY(account, folder, uidvalidity, uid));
                CREATE INDEX location_msg ON location(msg_id);
                CREATE TABLE body(
                  msg_id INTEGER PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE, raw BLOB, text TEXT, kind TEXT, rich INTEGER NOT NULL DEFAULT 0,
                  attachments TEXT NOT NULL DEFAULT '[]', fetched INTEGER NOT NULL);
                CREATE TABLE classification(
                  msg_id INTEGER NOT NULL REFERENCES message(id) ON DELETE CASCADE, classifier TEXT NOT NULL, question_set TEXT NOT NULL,
                  model_revision TEXT NOT NULL, answers TEXT NOT NULL, abstained TEXT NOT NULL DEFAULT '{}', latency_ms INTEGER NOT NULL,
                  shadow INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, PRIMARY KEY(msg_id, classifier, question_set));
                CREATE TABLE decision(
                  msg_id INTEGER PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE, category TEXT NOT NULL, score REAL, bucket TEXT NOT NULL,
                  detail TEXT NOT NULL DEFAULT '{}', matters INTEGER NOT NULL DEFAULT 0, why TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL);
                CREATE TABLE summary(
                  msg_id INTEGER NOT NULL REFERENCES message(id) ON DELETE CASCADE, version TEXT NOT NULL, data TEXT NOT NULL, model TEXT NOT NULL,
                  ms INTEGER, created INTEGER NOT NULL, PRIMARY KEY(msg_id, version));
                CREATE TABLE feedback(
                  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, kind TEXT NOT NULL, msg_id INTEGER, sender TEXT, payload TEXT NOT NULL DEFAULT '{}');
                CREATE INDEX feedback_kind ON feedback(kind, msg_id);
                CREATE TABLE snooze(kind TEXT NOT NULL, key TEXT NOT NULL, until INTEGER NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(kind, key));
                CREATE TABLE undo_token(id INTEGER PRIMARY KEY CHECK (id = 1), token TEXT NOT NULL, created INTEGER NOT NULL);
                CREATE TABLE write_log(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, account TEXT NOT NULL, folder TEXT NOT NULL, uid INTEGER,
                  action TEXT NOT NULL, result TEXT NOT NULL);
                CREATE TABLE setting(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE usage(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, purpose TEXT NOT NULL,
                  input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cost_micros INTEGER);
                CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                """)
        }
        // v2: what read-only sync needs to follow a copy over time (prototype `locations`), the truncation flag on
        // bodies, and a content-free record of every sync with its unread-set proof. Additive only.
        m.registerMigration("v2-sync") { db in
            try db.execute(sql: """
                ALTER TABLE location ADD COLUMN labels TEXT NOT NULL DEFAULT '';
                ALTER TABLE location ADD COLUMN ts INTEGER;
                ALTER TABLE location ADD COLUMN first_seen INTEGER;
                ALTER TABLE location ADD COLUMN last_seen INTEGER;
                ALTER TABLE location ADD COLUMN gone_at INTEGER;
                CREATE INDEX location_folder ON location(account, folder, uidvalidity, gone_at);
                ALTER TABLE body ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0;
                CREATE TABLE sync_run(
                  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, account TEXT NOT NULL, folder TEXT NOT NULL, first_pull INTEGER NOT NULL,
                  in_window INTEGER NOT NULL DEFAULT 0, new_messages INTEGER NOT NULL DEFAULT 0, flag_updates INTEGER NOT NULL DEFAULT 0,
                  gone INTEGER NOT NULL DEFAULT 0, bodies INTEGER NOT NULL DEFAULT 0, unread_before INTEGER NOT NULL DEFAULT 0,
                  unread_after INTEGER NOT NULL DEFAULT 0, unread_lost INTEGER NOT NULL DEFAULT 0, fault TEXT, error TEXT);
                CREATE INDEX sync_run_ts ON sync_run(ts);
                """)
        }
        // v3: folders configured but missing on the server are recorded as skipped (counts only). Additive.
        m.registerMigration("v3-folders") { db in
            try db.execute(sql: "ALTER TABLE sync_run ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0")
        }
        // R2-A: full-text search over sender, subject and synced body text (FTS5), kept in step by triggers. Bodies are
        // pruned when mail leaves the inbox, so body text is searchable for inbox mail only. Additive.
        m.registerMigration("r2a-search") { db in
            try db.execute(sql: """
                CREATE VIRTUAL TABLE search_fts USING fts5(sender, subject, body, tokenize = 'unicode61 remove_diacritics 2');
                INSERT INTO search_fts(rowid, sender, subject, body)
                  SELECT m.id, COALESCE(m.from_name, '') || ' ' || COALESCE(m.from_addr, ''), COALESCE(m.subject, ''), COALESCE(b.text, '')
                  FROM message m LEFT JOIN body b ON b.msg_id = m.id;
                CREATE TRIGGER search_message_ai AFTER INSERT ON message BEGIN
                  INSERT INTO search_fts(rowid, sender, subject, body)
                  VALUES (new.id, COALESCE(new.from_name, '') || ' ' || COALESCE(new.from_addr, ''), COALESCE(new.subject, ''), '');
                END;
                CREATE TRIGGER search_message_au AFTER UPDATE OF from_name, from_addr, subject ON message BEGIN
                  UPDATE search_fts SET sender = COALESCE(new.from_name, '') || ' ' || COALESCE(new.from_addr, ''),
                    subject = COALESCE(new.subject, '') WHERE rowid = new.id;
                END;
                CREATE TRIGGER search_message_ad AFTER DELETE ON message BEGIN
                  DELETE FROM search_fts WHERE rowid = old.id;
                END;
                CREATE TRIGGER search_body_ai AFTER INSERT ON body BEGIN
                  UPDATE search_fts SET body = COALESCE(new.text, '') WHERE rowid = new.msg_id;
                END;
                CREATE TRIGGER search_body_au AFTER UPDATE OF text ON body BEGIN
                  UPDATE search_fts SET body = COALESCE(new.text, '') WHERE rowid = new.msg_id;
                END;
                CREATE TRIGGER search_body_ad AFTER DELETE ON body BEGIN
                  UPDATE search_fts SET body = '' WHERE rowid = old.msg_id;
                END;
                """)
        }
        // R2-C: focus-reading highlights, keyed by Message-ID so they outlive the stored body. Offsets are UTF-16 units
        // into the extracted reader text. Additive.
        m.registerMigration("r2c-highlights") { db in
            try db.execute(sql: """
                CREATE TABLE highlight(
                  id INTEGER PRIMARY KEY, mid TEXT NOT NULL, start INTEGER NOT NULL, length INTEGER NOT NULL, text TEXT NOT NULL,
                  created INTEGER NOT NULL);
                CREATE INDEX highlight_mid ON highlight(mid, start);
                """)
        }
        // R2-D: feeds the reader follows (Out there) and their items, kept 30 days. Additive.
        m.registerMigration("r2d-feeds") { db in
            try db.execute(sql: """
                CREATE TABLE feed(
                  id INTEGER PRIMARY KEY, url TEXT UNIQUE NOT NULL, title TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'blog',
                  muted INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL, fetched INTEGER, error TEXT, etag TEXT, last_modified TEXT);
                CREATE TABLE feed_item(
                  id INTEGER PRIMARY KEY, feed_id INTEGER NOT NULL REFERENCES feed(id) ON DELETE CASCADE, guid TEXT NOT NULL,
                  title TEXT NOT NULL, link TEXT, author TEXT, published INTEGER NOT NULL, text TEXT NOT NULL DEFAULT '',
                  seen INTEGER NOT NULL DEFAULT 0, gist TEXT, gist_model TEXT, commercial INTEGER NOT NULL DEFAULT 0,
                  fetched INTEGER NOT NULL, UNIQUE(feed_id, guid));
                CREATE INDEX feed_item_published ON feed_item(published);
                """)
        }
        // R2-B: summaries keyed by message, prompt version and model, so switching back to a model is instant. Rows are
        // copied unchanged (v2 rows stay readable).
        m.registerMigration("r2b-summary-v3") { db in
            try db.execute(sql: """
                CREATE TABLE summary_r2b(
                  msg_id INTEGER NOT NULL REFERENCES message(id) ON DELETE CASCADE, version TEXT NOT NULL, data TEXT NOT NULL, model TEXT NOT NULL,
                  ms INTEGER, created INTEGER NOT NULL, PRIMARY KEY(msg_id, version, model));
                INSERT INTO summary_r2b(msg_id, version, data, model, ms, created) SELECT msg_id, version, data, model, ms, created FROM summary;
                DROP TABLE summary;
                ALTER TABLE summary_r2b RENAME TO summary;
                """)
        }
        // R3-A: Mark done on an agent thread, kept on this Mac, keyed by source and thread id. Additive.
        m.registerMigration("r3a-agent-done") { db in
            try db.execute(sql: """
                CREATE TABLE agent_done(
                  source TEXT NOT NULL, thread_id TEXT NOT NULL, marked INTEGER NOT NULL, PRIMARY KEY(source, thread_id));
                """)
        }
        // R3-B Out there: feeds from counterphase.toml (origin, the file's entry as JSON), digest/live mode, weekly budget,
        // per-feed mute words, OPML labels, Hacker News points, explicit saves (which outlive the 14-day fade), and the
        // reader's mutes by creator, domain or keyword.
        m.registerMigration("r3b-feeds") { db in
            try db.execute(sql: """
                ALTER TABLE feed ADD COLUMN origin TEXT NOT NULL DEFAULT 'ui';
                ALTER TABLE feed ADD COLUMN file_spec TEXT;
                ALTER TABLE feed ADD COLUMN mode TEXT NOT NULL DEFAULT 'digest';
                ALTER TABLE feed ADD COLUMN budget INTEGER;
                ALTER TABLE feed ADD COLUMN mute TEXT NOT NULL DEFAULT '[]';
                ALTER TABLE feed ADD COLUMN label TEXT NOT NULL DEFAULT '';
                ALTER TABLE feed_item ADD COLUMN saved INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE feed_item ADD COLUMN points INTEGER;
                CREATE TABLE feed_mute(kind TEXT NOT NULL, value TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(kind, value));
                """)
        }
        // R3-C: backoff for built-in connections, one row per feed. Additive.
        m.registerMigration("r3c-connections") { db in
            try db.execute(sql: """
                CREATE TABLE connection_state(
                  feed_id INTEGER PRIMARY KEY REFERENCES feed(id) ON DELETE CASCADE, next_at INTEGER NOT NULL DEFAULT 0,
                  failures INTEGER NOT NULL DEFAULT 0, status TEXT);
                """)
        }
        // R4 Personal agents (docs/briefs/counterphase-personal-agents.md): paired agents (keys live in the Keychain, never
        // here), their posts with an import status, items by a stable key per agent and series (dismissals, answers and
        // verdicts outlive editions), per-series settings, and the feedback events written to counterphase-out. Additive.
        m.registerMigration("r4-personal-agents") { db in
            try db.execute(sql: """
                CREATE TABLE pa_agent(
                  id TEXT PRIMARY KEY, name TEXT NOT NULL, kinds TEXT NOT NULL DEFAULT '[]', series TEXT NOT NULL DEFAULT '[]',
                  unsigned_ok INTEGER NOT NULL DEFAULT 0, daily_budget INTEGER NOT NULL DEFAULT 6,
                  created INTEGER NOT NULL, revoked INTEGER);
                CREATE TABLE pa_series(
                  agent TEXT NOT NULL REFERENCES pa_agent(id) ON DELETE CASCADE, series TEXT NOT NULL,
                  muted INTEGER NOT NULL DEFAULT 0, expected TEXT, PRIMARY KEY(agent, series));
                CREATE TABLE pa_post(
                  agent TEXT NOT NULL, id TEXT NOT NULL, digest TEXT NOT NULL, series TEXT, kind TEXT, ts INTEGER NOT NULL,
                  expires INTEGER, replaces TEXT, payload TEXT, status TEXT NOT NULL, reason TEXT, imported INTEGER NOT NULL,
                  file TEXT NOT NULL, superseded INTEGER NOT NULL DEFAULT 0, dismissed INTEGER NOT NULL DEFAULT 0, answer TEXT,
                  PRIMARY KEY(agent, id));
                CREATE INDEX pa_post_series ON pa_post(agent, series, ts);
                CREATE TABLE pa_item(
                  agent TEXT NOT NULL, series TEXT NOT NULL, key TEXT NOT NULL, post_id TEXT NOT NULL, digest TEXT NOT NULL,
                  first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, changed INTEGER NOT NULL DEFAULT 0,
                  state TEXT, verdict TEXT, PRIMARY KEY(agent, series, key));
                CREATE TABLE pa_feedback(
                  seq INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, ts INTEGER NOT NULL, event TEXT NOT NULL,
                  series TEXT, item TEXT, post TEXT, option TEXT);
                """)
        }
        // R4 deep summary and hand-over (docs/briefs/counterphase-deep-summary.md): the deep summary per item, prompt
        // version and model; the reader's own note; saves to the knowledge folder (file name only) and hand-overs to
        // agents. Items are keyed by text ("<Message-ID>", "feed:<feed>:<item>", "event:…", "agent:…") so rows
        // outlive the stored body. Additive.
        m.registerMigration("r4-deep-summary") { db in
            try db.execute(sql: """
                CREATE TABLE deep_summary(
                  item TEXT NOT NULL, version TEXT NOT NULL, model TEXT NOT NULL, data TEXT NOT NULL, ms INTEGER, created INTEGER NOT NULL,
                  PRIMARY KEY(item, version, model));
                CREATE TABLE item_note(item TEXT PRIMARY KEY, text TEXT NOT NULL, updated INTEGER NOT NULL);
                CREATE TABLE knowledge_save(
                  id INTEGER PRIMARY KEY, item TEXT NOT NULL, ts INTEGER NOT NULL, file TEXT NOT NULL, auto INTEGER NOT NULL DEFAULT 0);
                CREATE INDEX knowledge_save_item ON knowledge_save(item);
                CREATE TABLE handover(
                  id INTEGER PRIMARY KEY, item TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', agent TEXT NOT NULL, ts INTEGER NOT NULL,
                  file TEXT);
                CREATE INDEX handover_item ON handover(item, ts);
                CREATE INDEX handover_ts ON handover(ts);
                """)
        }
        // Agent dispatch, send-only (docs/briefs/counterphase-agent-dispatch.md, Marc 2 December 2026): one row per request
        // to a personal agent, written before any network call. The body is the exact bytes sent, so a retry with the
        // same Idempotency-Key (the row id) replays identical bytes. Tokens live in the Keychain, never here. Additive.
        m.registerMigration("r5-agent-dispatch") { db in
            try db.execute(sql: """
                CREATE TABLE dispatch_send(
                  id TEXT PRIMARY KEY, agent TEXT NOT NULL, origin TEXT NOT NULL, title TEXT NOT NULL, item TEXT,
                  body BLOB NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, window_start INTEGER NOT NULL,
                  first_sent INTEGER, last_attempt INTEGER, in_flight INTEGER NOT NULL DEFAULT 0,
                  attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0,
                  run_id TEXT, run_status TEXT, reply TEXT, error TEXT, checked INTEGER);
                CREATE INDEX dispatch_send_created ON dispatch_send(created);
                CREATE INDEX dispatch_send_status ON dispatch_send(status);
                """)
        }
        // Handled mail (owner, 2 December 2026): a reply sent from Counterphase marks the mail handled here at once, so
        // a sync that still reads the old flags (before the server's \Answered) cannot bring it back to the needs-you
        // sections. Local truth; the server flag only confirms it. Additive.
        m.registerMigration("r6-handled") { db in
            try db.execute(sql: """
                CREATE TABLE handled(msg_id INTEGER PRIMARY KEY, how TEXT NOT NULL, at INTEGER NOT NULL);
                """)
        }
        // Triage lanes (rules revision 2, 2 December 2026): the one-click List-Unsubscribe-Post header and the host of
        // the List-Unsubscribe link feed the strong bulk gate. Mail stored before keeps 0 and '' (List-Id and the
        // sending service still count). Additive.
        m.registerMigration("r7-bulk-headers") { db in
            try db.execute(sql: """
                ALTER TABLE message ADD COLUMN list_unsub_post INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE message ADD COLUMN list_unsub_host TEXT NOT NULL DEFAULT '';
                """)
        }
        // Hand-over trail (owner, 2 December 2026): what each hand-over actually did. `status` is saved, opened, copied
        // or failed for coding agents (personal agents read their send row through `ref`); `via` names the link that
        // opened. Rows from before say what they did: a file and a copy, or a copy alone. Additive.
        m.registerMigration("r7-handover-status") { db in
            try db.execute(sql: """
                ALTER TABLE handover ADD COLUMN status TEXT NOT NULL DEFAULT 'saved';
                ALTER TABLE handover ADD COLUMN via TEXT;
                ALTER TABLE handover ADD COLUMN ref TEXT;
                UPDATE handover SET status = 'copied';
                UPDATE handover SET status = 'sent', ref = NULL WHERE agent LIKE 'dispatch:%';
                """)
        }
        // Tracking side panel (docs/briefs/counterphase-side-panel.md, 2 December 2026): local marks on trackers, never the
        // mailbox. Keys are namespaced: "<tracker key>" → received | hidden; "sender|<org>" → not_delivery; "model|<tracker
        // key>" → the model's verdict; "name|<tracker key>" → a checked item name. Additive.
        m.registerMigration("r7-tracker-state") { db in
            try db.execute(sql: """
                CREATE TABLE tracker_state(key TEXT PRIMARY KEY, state TEXT NOT NULL, at INTEGER NOT NULL);
                """)
        }
        // Settings → Usage (owner, 2 December 2026): what each model call used. `input_tokens` stays every input token
        // billed; `cached_tokens` (cache reads) and `cache_write_tokens` are the parts of it priced differently.
        // `local` marks a call that never left this Mac; `estimated` marks token counts worked out from the length of
        // the text because the model reported none. Rows from before are local when their route was. Additive.
        m.registerMigration("usage-tracking-1") { db in
            try db.execute(sql: """
                ALTER TABLE usage ADD COLUMN cached_tokens INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE usage ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE usage ADD COLUMN local INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE usage ADD COLUMN estimated INTEGER NOT NULL DEFAULT 0;
                UPDATE usage SET local = 1 WHERE provider = 'appleOnDevice' OR (provider = 'openAICompatible' AND cost_micros = 0);
                CREATE INDEX usage_ts ON usage(ts);
                """)
        }
        // Dispatch bound to the full endpoint (codebase reviews, 2 December 2026): a request records the connection's whole
        // normalised base URL, not just its origin, so editing a connection's path cannot redirect a queued request.
        // Rows from before stay NULL and are held for the owner's confirmation. Additive.
        m.registerMigration("r8-dispatch-endpoint") { db in
            try db.execute(sql: "ALTER TABLE dispatch_send ADD COLUMN endpoint TEXT;")
        }
        // Filed folders (3 December 2026): the folders (or Gmail labels) whose mail shows in the feed besides the inbox,
        // per account, written from the account's folder choice. Empty at first: nothing new shows until the account's
        // choice is applied (settings or the next sync). Additive.
        m.registerMigration("filed-folders-1") { db in
            try db.execute(sql: """
                CREATE TABLE feed_folder (
                    account TEXT NOT NULL,
                    folder TEXT NOT NULL,
                    PRIMARY KEY (account, folder)
                ) WITHOUT ROWID;
                """)
        }
        // What Counterphase knows (3 December 2026; docs/proposals/2026-12-03-knowledge-and-teaching.md, slice 1).
        // `know_record`: rules, lists, interests, silences, facts and guidance, one envelope each, the kind's part as JSON
        // in `body`. `know_revision`: append-only, the record before and after every change, grouped by `batch` (one
        // save, one undo); its highest `seq` is the context revision. `item_mention`: per mail, the facts read at ingest
        // (links, bylines) and the records it matched, because bodies are pruned later. `know_decision`: per mail, the
        // records that decided it. `know_judgement`: a model's cached yes or no on a suggestion. Additive.
        m.registerMigration("knowledge-1") { db in
            try db.execute(sql: """
                CREATE TABLE know_record(
                  id TEXT PRIMARY KEY, kind TEXT NOT NULL, says TEXT NOT NULL, scope_kind TEXT NOT NULL,
                  scope_key TEXT NOT NULL DEFAULT '', scope_label TEXT NOT NULL DEFAULT '', state TEXT NOT NULL,
                  origin TEXT NOT NULL, created INTEGER NOT NULL, confirmed INTEGER, confidence REAL NOT NULL DEFAULT 1,
                  examples TEXT NOT NULL DEFAULT '[]', replaces TEXT, body TEXT NOT NULL DEFAULT '{}', updated INTEGER NOT NULL);
                CREATE INDEX know_record_kind ON know_record(kind, state);
                CREATE INDEX know_record_scope ON know_record(scope_kind, scope_key);
                CREATE TABLE know_revision(
                  seq INTEGER PRIMARY KEY AUTOINCREMENT, batch TEXT NOT NULL, record TEXT NOT NULL, ts INTEGER NOT NULL,
                  action TEXT NOT NULL, before TEXT, after TEXT, undoes TEXT);
                CREATE INDEX know_revision_record ON know_revision(record, seq);
                CREATE INDEX know_revision_batch ON know_revision(batch);
                CREATE TABLE item_mention(
                  msg_id INTEGER PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE, facts TEXT, mentions TEXT NOT NULL DEFAULT '[]',
                  rev INTEGER NOT NULL, updated INTEGER NOT NULL);
                CREATE TABLE know_decision(
                  msg_id INTEGER PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE, outcome TEXT NOT NULL, lane TEXT NOT NULL,
                  records TEXT NOT NULL, why TEXT NOT NULL, updated INTEGER NOT NULL);
                CREATE TABLE know_judgement(
                  msg_id INTEGER NOT NULL REFERENCES message(id) ON DELETE CASCADE, key TEXT NOT NULL, verdict INTEGER NOT NULL,
                  reason TEXT NOT NULL DEFAULT '', model TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(msg_id, key));
                """)
        }
        // Reply style (3 December 2026): replies the owner sent, as samples for learning how they write. `kind` is
        // edit (a Counterphase draft and what was sent), scratch (written here) or sent (their Sent mail, opt-in);
        // `ref` is unique (the compose session, or "sent:<Message-ID>"). `state`: ready, staged (Sent mail text not yet
        // checked to be the owner's own) or skipped (checked and not theirs, or aged out; kept empty so it is never
        // fetched again). The card itself is the knowledge record "style:<language>". Local only. Additive.
        m.registerMigration("reply-style-1") { db in
            try db.execute(sql: """
                CREATE TABLE style_sample(
                  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, ref TEXT NOT NULL UNIQUE, account TEXT NOT NULL DEFAULT '',
                  language TEXT NOT NULL DEFAULT '', contact TEXT NOT NULL DEFAULT '', domain TEXT NOT NULL DEFAULT '',
                  proposed TEXT, text TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL, created INTEGER NOT NULL,
                  state TEXT NOT NULL DEFAULT 'ready');
                CREATE INDEX style_sample_language ON style_sample(state, language, created);
                CREATE INDEX style_sample_contact ON style_sample(contact, ts);
                """)
        }
        // Feeds like Mail (3 December 2026): `feed_item.archived` (E, or a section's Archive all; Undo clears it),
        // `feed_item.image` (the picture the feed names for the item: media:thumbnail, media:content, an image
        // enclosure or the first <img>) and `feed.site` (the home page the feed declares, whose icon the list shows).
        // Additive.
        m.registerMigration("feeds-experience-1") { db in
            try db.execute(sql: """
                ALTER TABLE feed_item ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
                ALTER TABLE feed_item ADD COLUMN image TEXT;
                ALTER TABLE feed ADD COLUMN site TEXT;
                """)
        }
        // YouTube in Feeds (3 December 2026): `feed_item.video_id` (yt:videoId, or the id in the media:group's player
        // address) and `feed_item.duration` (seconds, when the feed gives it). Additive.
        m.registerMigration("feeds-video-1") { db in
            try db.execute(sql: """
                ALTER TABLE feed_item ADD COLUMN video_id TEXT;
                ALTER TABLE feed_item ADD COLUMN duration INTEGER;
                """)
        }
        // Typeset feed text (3 December 2026): `feed_item.html`, the item's own markup (content:encoded, Atom content,
        // JSON Feed content_html), capped at 400 KB. Read only for the open item; never shown as HTML. Additive.
        m.registerMigration("feeds-article-1") { db in
            try db.execute(sql: "ALTER TABLE feed_item ADD COLUMN html TEXT")
        }
        // Share (3 December 2026): favourite people for "share to sam": a name, nicknames or aliases (JSON array),
        // one address (unique), an optional relationship note. Not secret, so here rather than in the Keychain. Additive.
        m.registerMigration("share-1") { db in
            try db.execute(sql: """
                CREATE TABLE favourite_person(
                  id INTEGER PRIMARY KEY, name TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]', address TEXT NOT NULL UNIQUE,
                  note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL);
                """)
        }
        // Reading list (3 December 2026): mail and feed items saved to read, watch or listen to later (not Mail's
        // Later, which snoozes). `ref` is the item's knowledge key (the mail's Message-ID, "feed:<feed>:<item>"), so
        // saving twice finds the row. `text` is a plain snapshot: a feed may drop the item and a mail's body is pruned
        // once it leaves the inbox (a saved mail's body is kept while it is saved; see `pruneBodies`). `status`:
        // saved, done or dismissed; done and dismissed rows stay so Undo can bring them back. `tier`, `tier_why`,
        // `let_go` come from the occasional assistant-model tidy; `priority` is the cheap score. Local only. Additive.
        m.registerMigration("reading-list-1") { db in
            try db.execute(sql: """
                CREATE TABLE saved_item(
                  id INTEGER PRIMARY KEY, ref TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
                  source TEXT NOT NULL DEFAULT '', url TEXT, mail_id INTEGER, feed_id INTEGER, feed_item_id INTEGER, image TEXT,
                  text TEXT NOT NULL DEFAULT '', published INTEGER, saved INTEGER NOT NULL, opened INTEGER,
                  gist TEXT NOT NULL DEFAULT '', minutes INTEGER, priority REAL NOT NULL DEFAULT 0, favourite INTEGER NOT NULL DEFAULT 0,
                  lift INTEGER NOT NULL DEFAULT 0, tier TEXT, tier_why TEXT NOT NULL DEFAULT '', let_go TEXT,
                  status TEXT NOT NULL DEFAULT 'saved', status_at INTEGER);
                CREATE INDEX saved_item_status ON saved_item(status, saved);
                CREATE INDEX saved_item_mail ON saved_item(mail_id);
                """)
        }
        // Model-ranked feeds (3 December 2026): `feed_item.relevance` (0–3 from the assistant model, NULL until
        // scored), its plain reason, topic, model and time. `feed_signal`: what the reader did with an item (opened,
        // read, saved, starred, thumbs, archived unopened, muted, skipped…), with the source and topics as they were,
        // so the learned weights outlive the item. Not mail's `feedback` table: its msg_id means a mail, and feed item
        // ids share its number space. Local only; "Reset what Counterphase has learned" empties it. Additive.
        m.registerMigration("feeds-relevance-1") { db in
            try db.execute(sql: """
                ALTER TABLE feed_item ADD COLUMN relevance INTEGER;
                ALTER TABLE feed_item ADD COLUMN relevance_why TEXT;
                ALTER TABLE feed_item ADD COLUMN relevance_topic TEXT;
                ALTER TABLE feed_item ADD COLUMN relevance_model TEXT;
                ALTER TABLE feed_item ADD COLUMN relevance_at INTEGER;
                CREATE TABLE feed_signal(
                  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, item_id INTEGER NOT NULL, source TEXT NOT NULL DEFAULT '',
                  topics TEXT NOT NULL DEFAULT '[]', kind TEXT NOT NULL);
                CREATE INDEX feed_signal_ts ON feed_signal(ts);
                CREATE INDEX feed_signal_item ON feed_signal(item_id, kind);
                """)
        }
        // Retention (3 December 2026): `feed_item.kept_until`, set when the model keeps a highly rated item while the
        // reader was away; the item stays in Feeds until then, whatever the "Keep items for" window. Additive.
        m.registerMigration("feeds-retention-1") { db in
            try db.execute(sql: "ALTER TABLE feed_item ADD COLUMN kept_until INTEGER")
        }
        // Organised highlights (3 December 2026): what each highlighted item was (title, source, kind, date), kept
        // when the first highlight is made, so the Highlights list and the note's folder outlive the mail or feed
        // item. Highlights made before this fall back to the mail, saved and feed tables. Additive.
        m.registerMigration("highlights-organised-1") { db in
            try db.execute(sql: """
                CREATE TABLE highlight_item(
                  key TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT '',
                  author TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', url TEXT, date INTEGER NOT NULL DEFAULT 0,
                  mail_id INTEGER, updated INTEGER NOT NULL);
                """)
        }
        // What you've taught (3 December 2026): `know_fire`, one row per rule, revision, destination and item the rule
        // decided. The primary key makes a fire count once per item per revision, so redraws and reloads add nothing.
        m.registerMigration("taught-1") { db in
            try db.execute(sql: """
                CREATE TABLE know_fire(
                  record TEXT NOT NULL, rev INTEGER NOT NULL, dest TEXT NOT NULL, item TEXT NOT NULL, ts INTEGER NOT NULL,
                  PRIMARY KEY(record, rev, dest, item)) WITHOUT ROWID;
                CREATE INDEX know_fire_ts ON know_fire(record, ts);
                """)
        }
        // What agents finished (4 December 2026): one short line per workstream per local day, 30 days, never a body.
        m.registerMigration("agent-history-1") { db in
            try db.execute(sql: """
                CREATE TABLE agent_history(
                  agent TEXT NOT NULL, stream TEXT NOT NULL, day TEXT NOT NULL, ts INTEGER NOT NULL, line TEXT NOT NULL,
                  title TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '', turns INTEGER NOT NULL DEFAULT 1,
                  PRIMARY KEY(agent, stream, day));
                CREATE INDEX agent_history_ts ON agent_history(ts);
                """)
        }
        // Newsletters in Mail teach Feeds (4 December 2026): `feed_signal.origin` is 'mail' for a signal from a newsletter
        // read, saved or archived unopened in Mail (half the weight; item_id 0; only the sender's name or domain is
        // kept, never the subject, body or address). Existing rows are feed signals. Additive.
        m.registerMigration("feed-signal-origin-1") { db in
            try db.execute(sql: "ALTER TABLE feed_signal ADD COLUMN origin TEXT NOT NULL DEFAULT 'feed'")
        }
        m.registerMigration("agent-history-project-1") { db in
            try db.execute(sql: """
                ALTER TABLE agent_history ADD COLUMN project_root TEXT;
                ALTER TABLE agent_history ADD COLUMN chat_title TEXT;
                """)
        }
        // Which account's copy a body was read from (5 December 2026): one Message-ID can sit in two accounts, and a
        // reply quotes only text read from the copy whose header it answers. NULL for bodies stored before. Additive.
        m.registerMigration("body-account-1") { db in
            try db.execute(sql: "ALTER TABLE body ADD COLUMN account TEXT")
        }
        // Separate accounts with the same Message-ID keep independent headers, bodies and reply routes (5 December 2026).
        // Rebuilds `message` in place with UNIQUE(account, mid) while keeping every row id and child foreign key intact.
        m.registerMigration("message-account-mid-1", foreignKeyChecks: .deferred) { db in
            try db.execute(sql: """
                CREATE TABLE message_account_mid(
                  id INTEGER PRIMARY KEY, mid TEXT NOT NULL, account TEXT NOT NULL, ts INTEGER NOT NULL, hdr_ts INTEGER,
                  from_name TEXT, from_addr TEXT, to_addrs TEXT, cc_addrs TEXT, reply_to TEXT, subject TEXT, in_reply_to TEXT, refs TEXT,
                  list_unsub INTEGER NOT NULL DEFAULT 0, list_id TEXT, precedence TEXT, auto_submitted TEXT, esp INTEGER NOT NULL DEFAULT 0,
                  return_path TEXT, size INTEGER, snippet TEXT,
                  list_unsub_post INTEGER NOT NULL DEFAULT 0, list_unsub_host TEXT NOT NULL DEFAULT '',
                  UNIQUE(account, mid));
                INSERT INTO message_account_mid(id, mid, account, ts, hdr_ts, from_name, from_addr, to_addrs, cc_addrs, reply_to, subject,
                  in_reply_to, refs, list_unsub, list_id, precedence, auto_submitted, esp, return_path, size, snippet,
                  list_unsub_post, list_unsub_host)
                SELECT id, mid, account, ts, hdr_ts, from_name, from_addr, to_addrs, cc_addrs, reply_to, subject,
                  in_reply_to, refs, list_unsub, list_id, precedence, auto_submitted, esp, return_path, size, snippet,
                  list_unsub_post, list_unsub_host
                FROM message;
                DROP TABLE message;
                ALTER TABLE message_account_mid RENAME TO message;
                CREATE INDEX message_ts ON message(ts);
                CREATE INDEX message_mid ON message(mid);
                CREATE TRIGGER search_message_ai AFTER INSERT ON message BEGIN
                  INSERT INTO search_fts(rowid, sender, subject, body)
                  VALUES (new.id, COALESCE(new.from_name, '') || ' ' || COALESCE(new.from_addr, ''), COALESCE(new.subject, ''), '');
                END;
                CREATE TRIGGER search_message_au AFTER UPDATE OF from_name, from_addr, subject ON message BEGIN
                  UPDATE search_fts SET sender = COALESCE(new.from_name, '') || ' ' || COALESCE(new.from_addr, ''),
                    subject = COALESCE(new.subject, '') WHERE rowid = new.id;
                END;
                CREATE TRIGGER search_message_ad AFTER DELETE ON message BEGIN
                  DELETE FROM search_fts WHERE rowid = old.id;
                END;
                """)
        }
        m.registerMigration("agent-conversation-1") { db in
            try db.execute(sql: """
                ALTER TABLE message ADD COLUMN reply_line TEXT;
                CREATE INDEX message_sender_ts ON message(lower(from_addr), ts DESC);
                CREATE INDEX message_sender_reply_to ON message(lower(from_addr), account, in_reply_to);
                CREATE INDEX dispatch_send_agent ON dispatch_send(agent);
                """)
        }
        // Reading-time stats (the side panel's Stats section, 5 December 2026): daily aggregates of time spent reading,
        // one row per local day, area and category. Aggregates only, never message contents, never a network call.
        // `category` is a MailCategory raw value, or '' for reading without a mail category. Additive.
        m.registerMigration("reading-stats-1") { db in
            try db.execute(sql: """
                CREATE TABLE reading_stat(
                  day TEXT NOT NULL, area TEXT NOT NULL, category TEXT NOT NULL DEFAULT '',
                  seconds INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, area, category)) WITHOUT ROWID;
                CREATE INDEX reading_stat_day ON reading_stat(day);
                """)
        }
        m.registerMigration("stats-mail-actions-1") { db in
            try db.execute(sql: """
                CREATE TABLE stats_mail_action(
                  day TEXT NOT NULL, action TEXT NOT NULL, count INTEGER NOT NULL,
                  PRIMARY KEY(day, action)) WITHOUT ROWID;
                """)
        }
        // What an order mail states it cost (Spending, 5 December 2026), kept once its text has been read, so the
        // totals survive the body being pruned after an archive and a relaunch. `minor` and `currency` are NULL when
        // the text states no amount; `number` is the order number the text gave, for counting one order once. Additive.
        m.registerMigration("order-amount-1") { db in
            try db.execute(sql: """
                CREATE TABLE order_amount(
                  msg_id INTEGER PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
                  minor INTEGER, currency TEXT, number TEXT, read_at INTEGER NOT NULL);
                """)
        }
        // The web links in each mailing-list mail (Feeds' "already covered", 5 December 2026), kept when its text is
        // read and at the latest just before the text is pruned, so a feed item a newsletter already linked to is
        // still recognised once the newsletter is archived. One row per link; a single '' row marks a mail whose text
        // was read and held none. Additive.
        m.registerMigration("newsletter-link-1") { db in
            try db.execute(sql: """
                CREATE TABLE newsletter_link(
                  msg_id INTEGER NOT NULL REFERENCES message(id) ON DELETE CASCADE, link TEXT NOT NULL,
                  PRIMARY KEY(msg_id, link)) WITHOUT ROWID;
                """)
        }
        // Favourite people (6 December 2026): allow authors/creators without an email address and add `prioritise`
        // (default on) so Favourite people lifts their mail and feed posts as well as resolving Share… recipients.
        m.registerMigration("favourite-people-prioritise-1") { db in
            try db.execute(sql: """
                CREATE TABLE favourite_person_new(
                  id INTEGER PRIMARY KEY, name TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]',
                  address TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
                  prioritise INTEGER NOT NULL DEFAULT 1,
                  created INTEGER NOT NULL, updated INTEGER NOT NULL);
                INSERT INTO favourite_person_new(id, name, aliases, address, note, prioritise, created, updated)
                  SELECT id, name, aliases, address, note, 1, created, updated FROM favourite_person;
                DROP TABLE favourite_person;
                ALTER TABLE favourite_person_new RENAME TO favourite_person;
                CREATE UNIQUE INDEX favourite_person_address ON favourite_person(address) WHERE address != '';
                """)
        }
        // Unsubscribe (6 December 2026): store the full List-Unsubscribe URL (https or mailto) alongside the host so
        // Mail can offer one-click RFC 8058 unsubscribe or open the sender's unsubscribe link. Additive.
        m.registerMigration("mail-unsubscribe-url-1") { db in
            try db.execute(sql: "ALTER TABLE message ADD COLUMN list_unsub_url TEXT NOT NULL DEFAULT ''")
        }
        // Conversation root (6 December 2026): index each message's canonical conversation root so the reader can load
        // full back-and-forth threads (including Sent replies and archived turns) from the store. Additive.
        m.registerMigration("message-conversation-root-1") { db in
            try db.execute(sql: "ALTER TABLE message ADD COLUMN root TEXT NOT NULL DEFAULT ''")
            let rows = try Row.fetchAll(db, sql: "SELECT id, mid, in_reply_to, refs FROM message")
            for r in rows {
                let id: Int64 = r["id"]
                let mid: String = r["mid"] ?? ""
                let inReplyTo: String = r["in_reply_to"] ?? ""
                let refs: String = r["refs"] ?? ""
                if let root = ConversationRoot.compute(mid: mid, inReplyTo: inReplyTo, refs: refs) {
                    try db.execute(sql: "UPDATE message SET root = ? WHERE id = ?", arguments: [root, id])
                }
            }
            try db.execute(sql: "CREATE INDEX message_root ON message(account, root)")
        }
        // A local message row is stable across folders and UID generations, and belongs to one account.
        m.registerMigration("mail-reading-identity-1") { db in
            try db.execute(sql: """
                UPDATE OR IGNORE saved_item
                SET ref = 'mail:' || mail_id
                WHERE mail_id IS NOT NULL AND ref <> 'mail:' || mail_id;

                CREATE TEMP TABLE mail_highlight_keys(old_key TEXT PRIMARY KEY, new_key TEXT NOT NULL);
                INSERT INTO mail_highlight_keys
                SELECT key, 'mail:' || mail_id FROM highlight_item
                WHERE mail_id IS NOT NULL AND key <> 'mail:' || mail_id;
                INSERT OR IGNORE INTO mail_highlight_keys
                SELECT m.mid, 'mail:' || min(m.id)
                FROM message m
                JOIN (SELECT DISTINCT mid FROM highlight) h ON h.mid = m.mid
                GROUP BY m.mid HAVING count(*) = 1;

                UPDATE highlight SET mid = (SELECT new_key FROM mail_highlight_keys WHERE old_key = mid)
                WHERE mid IN (SELECT old_key FROM mail_highlight_keys);
                UPDATE OR IGNORE highlight_item SET key = (SELECT new_key FROM mail_highlight_keys WHERE old_key = key)
                WHERE key IN (SELECT old_key FROM mail_highlight_keys);
                UPDATE knowledge_save
                SET item = 'highlights:' || (SELECT new_key FROM mail_highlight_keys WHERE 'highlights:' || old_key = item)
                WHERE auto = 1 AND item IN (SELECT 'highlights:' || old_key FROM mail_highlight_keys);
                DROP TABLE mail_highlight_keys;
                """)
        }
        // X via Grok (7 December 2026): a Favourite people item's structured posts (one person's digest or one post) as
        // JSON, so the reader draws cards with reply and quote context instead of parsing text back. Additive.
        m.registerMigration("feed-item-payload-1") { db in
            try db.execute(sql: "ALTER TABLE feed_item ADD COLUMN payload TEXT")
        }
        m.registerMigration("retire-reddit-feeds-1") { db in
            try RetireRedditFeeds.migrate(db)
        }
        // Per-message attribution on accounts shared with agents (7 December 2026; CounterphaseCore/MailAttribution.swift).
        // `agent_stamp` and `delivered_to` keep the two headers attribution reads; `mail_attribution` is the last pass's
        // outcome per message (rewritten by diff on each rebuild); `attribution_override` is the owner's correction per
        // thread root or sender. Mail stored before has empty headers: it is the owner's until a thread, folder or
        // plus-address says otherwise. Additive.
        m.registerMigration("mail-attribution-1") { db in
            try db.execute(sql: """
                ALTER TABLE message ADD COLUMN agent_stamp TEXT NOT NULL DEFAULT '';
                ALTER TABLE message ADD COLUMN delivered_to TEXT NOT NULL DEFAULT '';
                ALTER TABLE message ADD COLUMN original_to TEXT NOT NULL DEFAULT '';
                CREATE TABLE mail_attribution(
                  msg_id INTEGER PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE, account TEXT NOT NULL,
                  owner TEXT NOT NULL, agent TEXT, source TEXT, maybe TEXT, agent_account TEXT, at INTEGER NOT NULL);
                CREATE INDEX mail_attribution_agent ON mail_attribution(agent, owner);
                CREATE INDEX mail_attribution_account ON mail_attribution(account);
                CREATE TABLE attribution_override(
                  kind TEXT NOT NULL, account TEXT NOT NULL, key TEXT NOT NULL, agent TEXT, at INTEGER NOT NULL,
                  PRIMARY KEY(kind, account, key)) WITHOUT ROWID;
                """)
        }
        // Podcast player (7 December 2026; docs/proposals/2026-12-07-podcast-player-fable.md §5 "What is stored").
        // `feed_item.episode` and `saved_item.episode`: the episode's audio enclosure, chapters and transcript links as
        // JSON (`EpisodeMedia`), copied on save so a saved episode plays after the feed drops it. `feed.speed`: the
        // show's speed. `saved_item.play_next`: when Play next put the episode at the top of Listen later (the queue).
        // `episode_progress`: one position per episode by knowledge key, kept 90 days after last play or
        // while saved. `episode_text`: chapters (and later transcript text and summary) fetched when an episode is
        // opened or played, capped at 2 MB per episode. Additive; older rows get their audio on the next refresh.
        m.registerMigration("podcast-1") { db in
            try db.execute(sql: """
                ALTER TABLE feed_item ADD COLUMN episode TEXT;
                ALTER TABLE saved_item ADD COLUMN episode TEXT;
                ALTER TABLE saved_item ADD COLUMN play_next INTEGER;
                ALTER TABLE feed ADD COLUMN speed REAL;
                CREATE TABLE episode_progress(
                  ref TEXT PRIMARY KEY, position REAL NOT NULL DEFAULT 0, duration REAL, finished INTEGER,
                  played INTEGER NOT NULL, feed_id INTEGER, title TEXT NOT NULL DEFAULT '', show TEXT NOT NULL DEFAULT '',
                  image TEXT, episode TEXT) WITHOUT ROWID;
                CREATE INDEX episode_progress_played ON episode_progress(played);
                CREATE TABLE episode_text(
                  ref TEXT PRIMARY KEY, chapters TEXT, chapters_source TEXT, transcript TEXT, summary TEXT,
                  fetched INTEGER NOT NULL) WITHOUT ROWID;
                """)
        }
        // Sent text in the search index (8 December 2026): the text of Sent mail with no stored body, read with
        // BODY.PEEK and written straight into `search_fts` (no `body` row, no raw copy), so Ask and Search find what the
        // owner wrote. One row per message so each is read once and its text leaves the index after
        // `sentBodyRetentionDays`. Additive.
        m.registerMigration("sent-text-index-1") { db in
            try db.execute(sql: """
                CREATE TABLE sent_text(
                  msg_id INTEGER PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE, ts INTEGER NOT NULL, fetched INTEGER NOT NULL);
                CREATE INDEX sent_text_ts ON sent_text(ts);
                """)
        }
        // Link-blog posts (7 December 2026): the post's own page when the entry's main link is the article it points
        // to (Daring Fireball's linked list: Atom rel=alternate is the article, rel=related the post). Additive, nullable.
        m.registerMigration("feed-item-post-link-1") { db in
            try db.execute(sql: "ALTER TABLE feed_item ADD COLUMN post_link TEXT")
        }
        // Learning within a busy source (7 December 2026): the within-source judge's verdict cached on the item
        // (`within_fit` 1 like what you read, 0 unsure, −1 like what you dismissed; NULL until judged), and the post's
        // title on a signal, so the judge has examples after the item is pruned. Titles are kept only for what was
        // read, acted on or archived unopened, never for a newsletter in Mail; they go with the signal. Additive.
        m.registerMigration("feeds-within-1") { db in
            try db.execute(sql: """
                ALTER TABLE feed_item ADD COLUMN within_fit INTEGER;
                ALTER TABLE feed_item ADD COLUMN within_why TEXT;
                ALTER TABLE feed_item ADD COLUMN within_model TEXT;
                ALTER TABLE feed_item ADD COLUMN within_at INTEGER;
                ALTER TABLE feed_signal ADD COLUMN title TEXT NOT NULL DEFAULT '';
                """)
        }
        // Podcast transcripts (7 December 2026): records whether `episode_text.transcript` came from the feed or
        // opt-in on-device transcription (`feed` | `local`). Additive, nullable, idempotent.
        m.registerMigration("podcast-transcript-1") { db in
            let cols = try db.columns(in: "episode_text").map(\.name)
            if !cols.contains("transcript_source") {
                try db.execute(sql: "ALTER TABLE episode_text ADD COLUMN transcript_source TEXT")
            }
        }
        // Readwise Reader (9 December 2026): the Reader document a Reading list row is linked to, pulled from Reader's
        // Later or sent there on save, so re-syncs never add it twice and Done archives it there. Additive, nullable.
        m.registerMigration("readwise-1") { db in
            let cols = try db.columns(in: "saved_item").map(\.name)
            if !cols.contains("readwise_id") {
                try db.execute(sql: """
                    ALTER TABLE saved_item ADD COLUMN readwise_id TEXT;
                    CREATE INDEX saved_item_readwise ON saved_item(readwise_id);
                    """)
            }
        }
        // Counterphase-only calendar (0.1.2): events kept in this store and never written to iCloud, Google or
        // Outlook (screenshots of a work calendar stay out of personal calendars). Times are Unix seconds. Additive.
        m.registerMigration("local-calendar-1") { db in
            try db.execute(sql: """
                CREATE TABLE IF NOT EXISTS local_event(
                  id TEXT PRIMARY KEY, title TEXT NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
                  all_day INTEGER NOT NULL DEFAULT 0, time_zone TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '',
                  notes TEXT NOT NULL DEFAULT '', call_platform TEXT, source_note TEXT NOT NULL DEFAULT '',
                  created_at INTEGER NOT NULL);
                CREATE INDEX IF NOT EXISTS local_event_start ON local_event(start_at, end_at);
                """)
        }
        // Track (W): follow-up tracking for mail (9 December 2026; docs/proposals/2026-12-09-mail-follow-up-tracking-fable.md).
        // `mail_followup`: one tracker per conversation and mode while open, with copies of who and what so a card still
        // reads after archiving or the body leaving the index; no foreign key to `message` on purpose. `message.auto_flags`:
        // three header facts kept at ingest (1 X-Auto-Response-Suppress, 2 a null Return-Path, 4 multipart/report).
        // Additive, idempotent.
        m.registerMigration("mail-followup-1") { db in
            try db.execute(sql: """
                CREATE TABLE IF NOT EXISTS mail_followup(
                  id INTEGER PRIMARY KEY, account TEXT NOT NULL DEFAULT '', msg_id TEXT NOT NULL, thread_root TEXT NOT NULL DEFAULT '',
                  mail_id INTEGER, subject TEXT NOT NULL DEFAULT '', counterparty TEXT NOT NULL DEFAULT '',
                  counterparty_addr TEXT NOT NULL DEFAULT '', mode TEXT NOT NULL, due_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
                  since_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', reminder_id TEXT,
                  snooze_count INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', resolved_mid TEXT, resolved_at INTEGER);
                CREATE INDEX IF NOT EXISTS mail_followup_due ON mail_followup(status, due_at);
                CREATE INDEX IF NOT EXISTS mail_followup_msg ON mail_followup(msg_id);
                CREATE INDEX IF NOT EXISTS mail_followup_root ON mail_followup(account, thread_root);
                """)
            let cols = try db.columns(in: "message").map(\.name)
            if !cols.contains("auto_flags") {
                try db.execute(sql: "ALTER TABLE message ADD COLUMN auto_flags INTEGER NOT NULL DEFAULT 0")
            }
        }
        return m
    }

    /// An in-memory or on-disk queue with foreign keys on and the schema applied.
    public static func open(path: String? = nil) throws -> DatabaseQueue {
        var config = Configuration()
        config.foreignKeysEnabled = true
        let q = try path.map { try DatabaseQueue(path: $0, configuration: config) } ?? DatabaseQueue(configuration: config)
        try migrator.migrate(q)
        return q
    }
}
