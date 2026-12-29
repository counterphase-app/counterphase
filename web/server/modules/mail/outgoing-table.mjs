/**
 * Mail that the person writes here: drafts, what is on its way, and what went out. A mail stays in this table under one id
 * from its first word until the mailbox has it, and its Message-ID is in it before anything leaves this computer.
 *
 * `draft`    the person is writing
 * `waiting`  the person pressed Send, and can still take it back
 * `queued`   the person chose Send when back online; survives restarts and holds for confirmation if overdue
 * `sending`  Counterphase talks to the mail server. No word of the mail has gone out
 * `text`     the text may have gone out. Written down before its first byte
 * `sent`     the mail server took it
 * `refused`  nothing went out, and `problem` says why
 * `unsure`   the connection broke during `text`. Only the mailbox or the person can tell
 * `binned`   a draft that the person threw away, for as long as Undo can bring it back
 * `gone`     only the id is left, so that a restored backup does not bring the draft back
 *
 * Every step to another state is one statement that names the state before it. So of two servers with the same folder, or
 * of a click and a clock, only one can win, and a mail can enter `sending` only from `waiting` or `queued`.
 */
export const OUTGOING_TABLES = `
  CREATE TABLE IF NOT EXISTS mail_outgoing (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL, changed_at INTEGER NOT NULL, claim TEXT, data TEXT NOT NULL
  ) WITHOUT ROWID;
`;

/** In these the person can still write. */
export const OPEN_STATES = Object.freeze(['draft', 'refused']);
/** Nobody but the sending itself may touch these. */
export const BUSY_STATES = Object.freeze(['waiting', 'sending', 'text']);
/** Approved by the person to send once the connection is back. Editable only after Cancel. */
export const QUEUED_STATES = Object.freeze(['queued']);

/**
 * @typedef {{
 *   to: string, cc: string, bcc?: string, subject: string, text: string, hasQuote: boolean, createdAt: number, messageId: string, pastIds?: string[], earlierIds?: string[],
 *   quote?: { intro: string, text: string }, reply?: { id: string, title: string, author: string, messageId: string, refs: string[], thread: string[], everyone: string, all?: boolean, private?: { by: string } },
 *   isFresh?: boolean, mayBeSent?: boolean, problem?: { text: string, kind: string }, sendAt?: number, textAt?: number, sentAt?: number, askAt?: number,
 *   isQueued?: boolean, queuedAt?: number, nextTryAt?: number, queueAttempts?: number,
 *   raw?: string, from?: string, recipients?: string[], copy?: 'waiting' | 'done', lookedAt?: number, isPut?: boolean,
 * }} OutgoingData
 *   `isFresh`: nothing was typed yet, so it is in no list. `mayBeSent`: it came out of an older copy of the data, which does not know
 *   what happened since. `raw` is the mail as it goes out. `copy` is whether the folder for sent mail has it. `askAt` is from when
 *   the person can be asked, and `lookedAt` when the mailbox was last looked through without finding it.
 *   `pastIds` are of this same mail, `earlierIds` of one that it was before the person changed it. `isPut`: its copy was put in the folder for sent mail
 * @typedef {{ id: string, source: string, state: string, version: number, changedAt: number, claim: string | null, data: OutgoingData }} Outgoing
 */

/** @param {import('node:sqlite').DatabaseSync} db @param {(work: () => void) => void} inOne @param {() => void} [onChange] */
export function openOutgoingTable(db, inOne, onChange = () => {}) {
  const sql = Object.fromEntries(Object.entries({
    get: 'SELECT * FROM mail_outgoing WHERE id = ?',
    all: "SELECT * FROM mail_outgoing WHERE state <> 'gone' ORDER BY changed_at DESC, id",
    add: 'INSERT INTO mail_outgoing (id, source, state, version, changed_at, data) VALUES (?, ?, ?, 1, ?, ?)',
    put: 'UPDATE mail_outgoing SET source = ?, state = ?, version = ?, changed_at = ?, claim = ?, data = ? WHERE id = ? AND state = ? AND version = ?',
    unused: "DELETE FROM mail_outgoing WHERE state = 'draft' AND data ->> '$.isFresh' AND changed_at < ?",
    settledOld: "DELETE FROM mail_outgoing WHERE state = 'sent' AND data ->> '$.copy' = 'done' AND changed_at < ?",
    ofSource: 'DELETE FROM mail_outgoing WHERE source = ?',
  }).map(([name, text]) => [name, db.prepare(text)]));
  const toRow = (row) => (row ? /** @type {Outgoing} */ ({ id: row.id, source: row.source, state: row.state, version: row.version, changedAt: row.changed_at, claim: row.claim, data: JSON.parse(row.data) }) : null);
  const get = (id) => (typeof id === 'string' ? toRow(sql.get.get(id)) : null);
  return {
    get,
    /** Everything that is more than an id, newest change first. @returns {Outgoing[]} */
    all: () => sql.all.all().map(toRow),

    /** @param {{ id: string, source: string, at: number, data: OutgoingData }} row */
    add({ id, source, at, data }) {
      inOne(() => void sql.add.run(id, source, 'draft', at, JSON.stringify(data).toWellFormed()));
      onChange();
      return get(id);
    },

    /**
     * One step. Null when the mail is no longer in one of the states `from`, or was changed since, and then nothing happened.
     * @param {string} id @param {{ from: readonly string[], version?: number, claim?: string }} expected
     * @param {{ state?: string, source?: string, claim?: string | null, data?: Partial<OutgoingData> | ((data: OutgoingData) => OutgoingData) }} next @param {number} at
     * @returns {Outgoing | null}
     */
    step(id, expected, next, at) {
      let done = false;
      inOne(() => {
        const row = get(id);
        if (!row || !expected.from.includes(row.state)) return;
        if (expected.version !== undefined && row.version !== expected.version) return;
        if (expected.claim !== undefined && row.claim !== expected.claim) return;
        const data = typeof next.data === 'function' ? next.data(row.data) : { ...row.data, ...next.data };
        const { changes } = sql.put.run(next.source ?? row.source, next.state ?? row.state, row.version + 1, at, next.claim === undefined ? row.claim : next.claim, JSON.stringify(data).toWellFormed(), id, row.state, row.version);
        done = Number(changes) === 1;
      });
      if (done) onChange();
      return done ? get(id) : null;
    },

    /** Drafts in which nothing was ever typed. Of all others the id stays. @param {number} before */
    dropUnused(before) {
      let changed = 0;
      inOne(() => {
        changed = Number(sql.unused.run(before).changes);
      });
      if (changed > 0) onChange();
    },

    /** Clear settled sent tombstones older than `before`; drafts, queued, refused, unsure and unsettled sends stay untouched. @param {number} before */
    dropSettled(before) {
      let changed = 0;
      inOne(() => {
        changed = Number(sql.settledOld.run(before).changes);
      });
      if (changed > 0) onChange();
      return changed;
    },
    /** Inside a change of the caller. @param {string} source */
    removeSource(source) {
      if (Number(sql.ofSource.run(source).changes) > 0) onChange();
    },
  };
}
