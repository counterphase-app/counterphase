/** The tasks and projects of the person, as their agents or they themselves wrote them. */

/** Not one of the numbered steps, so that an earlier version still opens the database and leaves it alone. */
export const WORK_TABLES = 'CREATE TABLE IF NOT EXISTS work (id TEXT PRIMARY KEY, data TEXT NOT NULL);';
/** The row with the last number of a change. It is no entry. */
export const COUNT_ROW = 'count';
