/**
 * The calendars of the person as they are on their servers, one year back and two ahead. Only this feature reads them,
 * through the person's door. Agents get the events of the next days, as items, when the account is open to them.
 */

/** Not one of the numbered steps, so that an earlier version still opens the database and leaves these alone. */
export const CALENDAR_TABLES = ['calendars', 'calendar_objects', 'calendar_changes'].map((name) => `CREATE TABLE IF NOT EXISTS ${name} (id TEXT PRIMARY KEY, data TEXT NOT NULL);`).join('\n');

/** @param {import('node:sqlite').DatabaseSync} db @param {string[]} sources   Accounts that the person removed */
export function forgetCalendars(db, sources) {
  for (const source of sources.filter((one) => one.startsWith('calendar:'))) {
    const account = source.slice('calendar:'.length);
    for (const name of ['calendars', 'calendar_objects', 'calendar_changes']) db.prepare(`DELETE FROM ${name} WHERE data ->> '$.account' = ?`).run(account);
    db.prepare("DELETE FROM changes WHERE data ->> '$.undo.was.account' = ?").run(account);
  }
}
