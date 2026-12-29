/** Messages from the person's approved agents: questions, alerts and results. */

/** Not one of the numbered steps, so that an earlier version still opens the database and leaves it alone. */
export const MESSAGES_TABLES = `
  CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS notifications (id TEXT PRIMARY KEY, data TEXT NOT NULL);
`;
/** The row with the last confirmation number and revision base. It is no entry. */
export const COUNT_ROW = 'count';
