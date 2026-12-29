/**
 * The tables of this feature. Not numbered steps, so that an earlier version still opens the database and leaves them alone.
 *
 * - `history`: what the person opened, played, saved or answered, for a year, also after the item is gone
 * - `changes`: what was done in the last 30 days, with what Undo needs
 * - `deleted`: ids of what was deleted on purpose, so that a restored backup does not bring it back
 * - `kept_own`: what the person saved or wrote on items of an account or source that they removed: the title and their own
 *   words, never the text of the item. Only for the person
 * - `gone`: items that left by age and that their feed can still list. Without this, one without a date would come back as new
 */
import crypto from 'node:crypto';

export const KEEP_TABLES = `
  CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS changes (n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS deleted (kind TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS gone (id TEXT PRIMARY KEY, at INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS kept_own (id TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID;
`;

/** The address of a source that was removed is not written down, only this. @param {string} id */
export const sourceMark = (id) => crypto.createHash('sha256').update(id).digest('hex').slice(0, 24);

/**
 * What was deleted on purpose. Only ids and times, never a title.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function openDeleted(db) {
  const put = db.prepare('INSERT INTO deleted (kind, id, at) VALUES (?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET at = excluded.at');
  const remove = db.prepare('DELETE FROM deleted WHERE kind = ? AND id = ?');
  const read = db.prepare('SELECT kind, id, at FROM deleted');
  return {
    /** `all` is everything of a kind until then. @param {'item' | 'note' | 'source' | 'history' | 'learning' | 'rule' | 'reminder' | 'work' | 'message' | 'highlight' | 'conversation'} kind @param {string} id */
    add: (kind, id, at) => void put.run(kind, id, at),
    /** It came back, by Undo or because the person added it again. */
    remove: (kind, id) => void remove.run(kind, id),
    /** @returns {{ kind: string, id: string, at: number }[]} */
    all: () => read.all().map((row) => ({ ...row })),
  };
}

/** @param {import('node:sqlite').DatabaseSync} db */
export function openGone(db) {
  const put = db.prepare('INSERT INTO gone (id, at) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at');
  const known = new Map(db.prepare('SELECT id, at FROM gone').all().map(({ id, at }) => [id, at]));
  return {
    has: (id) => known.has(id),
    /** Also when it is seen again, so that it is remembered for as long as it is listed. */
    add(ids, at) {
      for (const id of ids) {
        put.run(id, at);
        known.set(id, at);
      }
    },
    clear(before = Infinity) {
      for (const [id, at] of known) if (at < before) known.delete(id);
      if (before === Infinity) db.prepare('DELETE FROM gone').run();
      else db.prepare('DELETE FROM gone WHERE at < ?').run(before);
    },
  };
}
