/**
 * Which items something was made from: a note, what an AI wrote from several items, a conversation. It can't be found
 * out later, so it is written down when the thing is made. What an AI says about one item alone already has its id.
 */

/** `event` is an event that came with a mail or a file in one. `judgement` is what an AI said about which items report one event. Ask writes `conversation` once it exists. A `highlight` keeps its item, like a `note`. */
export const BASIS_TYPES = ['note', 'event', 'summary', 'judgement', 'conversation', 'highlight'];
/** Ask writes down all that its agent was told of, which is more than any agent names itself. */
export const MAX_BASIS = 500;

/** Not one of the numbered steps: it changes no other table, and the copies from before an update keep their version. */
export const BASIS_TABLE = `
  CREATE TABLE IF NOT EXISTS based_on (type TEXT NOT NULL, id TEXT NOT NULL, item TEXT NOT NULL, PRIMARY KEY (type, id, item)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS based_on_item ON based_on (item);
`;

/** @typedef {{ type: string, id: string }} Made */

/** @param {import('node:sqlite').DatabaseSync} db   Writing is for the caller to put in a transaction */
export function openBasis(db) {
  const add = db.prepare('INSERT OR IGNORE INTO based_on (type, id, item) VALUES (?, ?, ?)');
  const clear = db.prepare('DELETE FROM based_on WHERE type = ? AND id = ?');
  const find = db.prepare('SELECT type, id FROM based_on WHERE item = ? ORDER BY type, id');
  const list = db.prepare('SELECT id, item FROM based_on WHERE type = ? ORDER BY id, item');
  const forget = db.prepare("DELETE FROM based_on WHERE item = ? OR (type IN ('note', 'event', 'summary') AND id = ?)");
  const forgetAllBut = db.prepare("DELETE FROM based_on WHERE (item = ? AND type NOT IN ('note', 'event')) OR (type IN ('note', 'event', 'summary') AND id = ?)");
  const forgetMade = db.prepare("DELETE FROM based_on WHERE (item = ? AND type IN ('summary', 'judgement', 'conversation')) OR (type = 'summary' AND id = ?)");
  return {
    /** Takes the place of what was there. @param {string[]} items */
    set(type, id, items) {
      clear.run(type, id);
      for (const item of items) if (item !== id || type === 'summary') add.run(type, id, item);
    },
    add: (type, id, item) => void add.run(type, id, item),
    /** @returns {Made[]} */
    find: (item) => find.all(item).map(({ type, id }) => ({ type, id })),
    /** @returns {Map<string, string[]>} */
    list(type) {
      const all = new Map();
      for (const { id, item } of list.all(type)) all.set(id, [...(all.get(id) || []), item]);
      return all;
    },
    /** For an item that became private. Notes and events keep theirs, because it makes them private too. @param {string} id */
    forgetMade: (id) => forgetMade.run(id, id),
    /** What is gone is no basis any more, and has none. @param {string} id   Of an item or a note */
    forget: (id) => forget.run(id, id),
    /** The same for a mail or an event of an account. Notes and events made from it keep its id, so that they stay private. @param {string} id */
    forgetClosed: (id) => forgetAllBut.run(id, id),
  };
}
