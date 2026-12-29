/**
 * The taste graph in the database: things, and the links between them. Both are calculated from the signals and from what
 * an AI found, and written again with every change. `taste_choices` is what the person corrected, and only that is read.
 * Not numbered steps, so that an earlier version still opens the database and leaves these alone.
 */
export const TASTE_TABLES = `
  CREATE TABLE IF NOT EXISTS taste_things (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS taste_links (
    id TEXT PRIMARY KEY, from_id TEXT NOT NULL, to_id TEXT NOT NULL, kind TEXT NOT NULL, strength REAL NOT NULL, items INTEGER NOT NULL, first_at INTEGER, last_at INTEGER
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS taste_choices (id TEXT PRIMARY KEY, data TEXT NOT NULL);
`;

export const LABEL_TABLES = `
  CREATE TABLE IF NOT EXISTS local_labels (
    id TEXT PRIMARY KEY, label TEXT NOT NULL, confidence REAL NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL, rule_id TEXT
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS label_rules (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS label_priorities (
    id TEXT PRIMARY KEY, priority TEXT NOT NULL, action TEXT NOT NULL, at INTEGER NOT NULL
  ) WITHOUT ROWID;
`;

export const TASTE_ROWS = {
  taste_things: { toRow: ({ type, name }, id) => ({ id, type, name: name.toWellFormed() }), fromRow: ({ type, name }) => ({ type, name }) },
  taste_links: {
    toRow: ({ from, to, kind, strength, items, first, last }, id) => ({ id, from_id: from, to_id: to, kind, strength, items, first_at: first, last_at: last }),
    fromRow: ({ from_id: from, to_id: to, kind, strength, items, first_at: first, last_at: last }) => ({ from, to, kind, strength, items, first, last }),
  },
};

export const LABEL_ROWS = {
  local_labels: {
    toRow: ({ label, confidence, action, at, ruleId }, id) => ({ id, label, confidence, action, at, rule_id: ruleId ?? null }),
    fromRow: ({ label, confidence, action, at, rule_id: ruleId }) => ({ label, confidence, action, at, ...(ruleId ? { ruleId } : {}) }),
  },
  label_priorities: {
    toRow: ({ priority, action, at }, id) => ({ id, priority, action, at }),
    fromRow: ({ priority, action, at }) => ({ priority, action, at }),
  },
};
