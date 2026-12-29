/** Private local metadata for agent lifecycle events and per-source contact diagnostics. */

/** Not one of the numbered steps, so that an earlier version still opens the database and leaves it alone. */
export const AGENT_EVENTS_TABLES = 'CREATE TABLE IF NOT EXISTS agent_events (id TEXT PRIMARY KEY, data TEXT NOT NULL);';
