-- The whole schema as Counterphase made it at version 2, before the mail indexes of versions 3 to 5. Never edit it.
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE items (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, kind TEXT, title TEXT NOT NULL, author TEXT, url TEXT, excerpt TEXT, body TEXT,
    published_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, more TEXT NOT NULL
  );
CREATE TABLE states (
    id TEXT PRIMARY KEY, status TEXT, saved INTEGER, pinned INTEGER, read INTEGER, saved_bucket TEXT, note TEXT, updated_at INTEGER,
    by_agent TEXT
  , section_choice TEXT);
CREATE TABLE notes (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER, updated_at INTEGER,
    status TEXT, saved INTEGER, pinned INTEGER, read INTEGER, saved_bucket TEXT, note TEXT
  );
CREATE TABLE feeds (url TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE ai_results (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE ai_signals (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE ai_state (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE search_ids (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE);
CREATE VIRTUAL TABLE search USING fts5(title, author, text, note, tokenize = "unicode61 remove_diacritics 2");
CREATE TABLE based_on (type TEXT NOT NULL, id TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY (type, id, item)) WITHOUT ROWID;
CREATE INDEX based_on_item ON based_on (item);
CREATE TABLE brief_added (
    id TEXT PRIMARY KEY,
    day TEXT NOT NULL,
    added_at INTEGER NOT NULL
  ) WITHOUT ROWID;
CREATE TABLE choices (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;
CREATE TABLE history (id TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE changes (n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE deleted (kind TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;
CREATE TABLE gone (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE rules (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE rule_changes (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE rule_verdicts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE calendars (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE calendar_objects (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE calendar_changes (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE reminders (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE tracker_state (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE work (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE messages (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE notifications (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE agent_events (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE ask_conversations (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE taste_things (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE taste_links (
    id TEXT PRIMARY KEY, from_id TEXT NOT NULL, to_id TEXT NOT NULL, kind TEXT NOT NULL, strength REAL NOT NULL, items INTEGER NOT NULL, first_at INTEGER, last_at INTEGER
  ) WITHOUT ROWID;
CREATE TABLE taste_choices (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE local_labels (
    id TEXT PRIMARY KEY, label TEXT NOT NULL, confidence REAL NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL, rule_id TEXT
  ) WITHOUT ROWID;
CREATE TABLE label_rules (id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE label_priorities (
    id TEXT PRIMARY KEY, priority TEXT NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL
  ) WITHOUT ROWID;
CREATE TABLE ai_attempts (id TEXT PRIMARY KEY, day TEXT NOT NULL, at INTEGER NOT NULL, automatic INTEGER NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL) WITHOUT ROWID;
CREATE INDEX ai_attempts_by_day ON ai_attempts (day, automatic);
CREATE TABLE ai_attempt_days (day TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE mail_folders (
    source TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, uid_validity TEXT, checked_at INTEGER, PRIMARY KEY (source, path)
  ) WITHOUT ROWID;
CREATE TABLE mail_messages (
    n INTEGER PRIMARY KEY, source TEXT NOT NULL, folder TEXT NOT NULL, uid INTEGER NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL,
    seen INTEGER NOT NULL, answered INTEGER NOT NULL, thread TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (source, folder, uid)
  );
CREATE INDEX mail_messages_id ON mail_messages (id);
CREATE TABLE mail_read_later (
    id TEXT PRIMARY KEY, source TEXT NOT NULL
  ) WITHOUT ROWID;
CREATE TABLE mail_made (
    id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, made_from TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (id, kind)
  ) WITHOUT ROWID;
CREATE VIRTUAL TABLE mail_search USING fts5(title, people, text, tokenize = "unicode61 remove_diacritics 2");
CREATE TABLE mail_changes (
    n INTEGER PRIMARY KEY, batch INTEGER NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL
  );
CREATE INDEX mail_changes_state ON mail_changes (state);
CREATE TABLE mail_later (id TEXT PRIMARY KEY, source TEXT NOT NULL, until INTEGER NOT NULL, is_back INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
CREATE TABLE mail_outgoing (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL, changed_at INTEGER NOT NULL, claim TEXT, data TEXT NOT NULL
  ) WITHOUT ROWID;
CREATE TABLE mail_follow_ups (
    source TEXT NOT NULL, id TEXT NOT NULL, message_id TEXT NOT NULL, sent_at INTEGER NOT NULL,
    subject TEXT NOT NULL, recipients TEXT NOT NULL, due_at INTEGER NOT NULL,
    PRIMARY KEY (source, id)
  ) WITHOUT ROWID;
PRAGMA user_version = 2;
