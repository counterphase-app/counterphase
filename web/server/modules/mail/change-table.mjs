/**
 * What the person did with their mail: a list of changes that each go to the mailbox once, and the mail that comes back at
 * a time. The list is also the log that the person can read, so it says in words what happened.
 *
 * A change is `waiting` until it is sent, `sending` while nobody knows whether the mailbox has it, and then `done`,
 * `refused`, or `undone` when the person took it back before it was sent.
 */

export const CHANGE_TABLES = `
  CREATE TABLE IF NOT EXISTS mail_changes (
    n INTEGER PRIMARY KEY, batch INTEGER NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS mail_changes_state ON mail_changes (state);
  CREATE TABLE IF NOT EXISTS mail_later (id TEXT PRIMARY KEY, source TEXT NOT NULL, until INTEGER NOT NULL, is_back INTEGER NOT NULL DEFAULT 0) WITHOUT ROWID;
`;

/**
 * @typedef {{ n: number, id: string, at: number, externalId: string, messageId: string }} ChangedMail   `n` is its row in the table of messages
 * @typedef {{ path: string, name: string, role: string }} Place   Without a path it is the folder with this role, which may still have to be made
 * @typedef {{
 *   n: number, batch: number, source: string, at: number, state: 'waiting' | 'sending' | 'done' | 'refused' | 'undone',
 *   kind: 'archive' | 'bin' | 'move' | 'inbox' | 'read' | 'unread' | 'unsubscribe', title: string, count: number, account: string, mails: ChangedMail[],
 *   learnHandling?: number, from?: Place, to?: Place, undoes?: number, undoneBy?: number, message?: string, was?: Record<string, object>, isSeen?: boolean, isNoted?: boolean, sender?: string,
 * }} Change
 */

const OPEN = "('waiting', 'sending')";

/** @param {import('node:sqlite').DatabaseSync} db @param {(work: () => void) => void} inOne @param {() => void} onChange   Where a mail is shown can be different now */
export function openChangeTable(db, inOne, onChange) {
  const sql = Object.fromEntries(Object.entries({
    get: 'SELECT * FROM mail_changes WHERE n = ?',
    batch: 'SELECT * FROM mail_changes WHERE batch = ? ORDER BY n',
    open: `SELECT * FROM mail_changes WHERE state IN ${OPEN} ORDER BY n`,
    list: 'SELECT * FROM mail_changes ORDER BY n DESC LIMIT ?',
    last: 'SELECT max(n) AS n FROM mail_changes',
    put: 'INSERT OR REPLACE INTO mail_changes (n, batch, source, at, state, data) VALUES (?, ?, ?, ?, ?, ?)',
    old: `DELETE FROM mail_changes WHERE at < ? AND state NOT IN ${OPEN}`,
    later: 'SELECT * FROM mail_later',
    putLater: 'INSERT OR REPLACE INTO mail_later (id, source, until) VALUES (?, ?, ?)',
    back: 'UPDATE mail_later SET is_back = 1 WHERE id = ?',
    dropLater: 'DELETE FROM mail_later WHERE id = ?',
  }).map(([name, text]) => [name, db.prepare(text)]));
  const toChange = ({ data, ...row }) => /** @type {Change} */ ({ ...row, ...JSON.parse(data) });
  /** @type {Change[] | null} */
  let open = null;
  /** @type {Map<string, { source: string, until: number, isBack: boolean }> | null} */
  let later = null;
  const forget = () => {
    open = later = null;
    onChange();
  };
  function write(work) {
    try {
      inOne(work);
    } finally {
      forget();
    }
  }
  const put = ({ n, batch, source, at, state, ...data }) => sql.put.run(n, batch, source, at, state, JSON.stringify(data).toWellFormed());
  const patchRow = (n, patch) => {
    const row = sql.get.get(n);
    if (row) put({ ...toChange(row), ...patch });
  };
  const allOpen = () => (open ||= sql.open.all().map(toChange));
  const allLater = () => (later ||= new Map(sql.later.all().map(({ id, source, until, is_back: isBack }) => [id, { source, until, isBack: Boolean(isBack) }])));

  return {
    /** @param {Omit<Change, 'n' | 'batch' | 'state'>[]} changes @returns {Change[]} */
    add(changes) {
      const first = (sql.last.get().n || 0) + 1;
      const added = changes.map((change, index) => /** @type {Change} */ ({ ...change, n: first + index, batch: first, state: 'waiting' }));
      write(() => added.forEach(put));
      return added;
    },
    /** Something that is already over, and that no mailbox has to hear. @param {Omit<Change, 'n' | 'batch'>} change */
    record(change) {
      const n = (sql.last.get().n || 0) + 1;
      write(() => put(/** @type {Change} */ ({ ...change, n, batch: n })));
    },
    /** @param {number} n @param {Partial<Change>} patch @param {() => void} [andAlso]   In the same change of the database */
    update(n, patch, andAlso = () => {}) {
      write(() => {
        andAlso();
        patchRow(n, patch);
      });
    },
    /** @param {Array<[number, Partial<Change>]>} patches */
    updateMany(patches) {
      if (patches.length) write(() => patches.forEach(([n, patch]) => patchRow(n, patch)));
    },
    get: (n) => (Number.isSafeInteger(n) && sql.get.get(n) ? toChange(sql.get.get(n)) : null),
    batch: (batch) => (Number.isSafeInteger(batch) ? sql.batch.all(batch).map(toChange) : []),
    /** What the mailbox does not have yet, in the order of the person. */
    open: allOpen,
    list: (limit = 200) => sql.list.all(limit).map(toChange),
    tidy: (before) => void sql.old.run(before),

    /** Where the person put a message, when the mailbox does not know that yet. By its row. @returns {Map<number, { to?: Place, isSeen?: boolean }>} */
    shown() {
      const found = new Map();
      for (const { kind, mails, to } of allOpen()) {
        for (const { n } of mails) {
          if (to) found.set(n, { ...found.get(n), to });
          else if (kind === 'read' || kind === 'unread') found.set(n, { ...found.get(n), isSeen: kind === 'read' });
        }
      }
      return found;
    },

    /** Mail that the person put away for a while, by id. */
    later: allLater,
    /** @param {string[]} ids @param {number | null} until */
    setLater(ids, source, until) {
      write(() => ids.forEach((id) => (until ? sql.putLater.run(id, source, until) : sql.dropLater.run(id))));
    },
    /** It stays in the table, so that mail that came back is in the list however old it is. @param {string[]} ids */
    markBack(ids) {
      if (ids.length) write(() => ids.forEach((id) => sql.back.run(id)));
    },

    forget,
    /** Inside a change of the caller. @param {string} source */
    removeSource(source) {
      db.prepare('DELETE FROM mail_changes WHERE source = ?').run(source);
      db.prepare('DELETE FROM mail_later WHERE source = ?').run(source);
      forget();
    },
  };
}
