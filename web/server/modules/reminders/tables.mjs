/** Counterphase's own reminders. Only this feature reads them. Agents never hear of one that was made from a private item. */

/** Not one of the numbered steps, so that an earlier version still opens the database and leaves it alone. */
export const REMINDER_TABLES = 'CREATE TABLE IF NOT EXISTS reminders (id TEXT PRIMARY KEY, data TEXT NOT NULL);';
