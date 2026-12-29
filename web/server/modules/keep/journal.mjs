/**
 * What was done in the last 30 days, by whom, and how it was before. Each one can be undone, unless something later
 * changed the same thing: that one goes first. A row names everything that it changed by a key, such as `<item>:saved`.
 */
import { isDeepStrictEqual } from 'node:util';

import { currentAgent } from '../../agents/current.mjs';
import { CounterphaseError } from '../../errors.mjs';
import { DAY_MS } from './limits.mjs';

export const CHANGES_DAYS = 30;
const MAX_ROWS = 5000;
/** Typing a note is one change, and so is moving a section three places. */
const SAME_MS = 5 * 60_000;

/**
 * @typedef {{ kind: 'items' | 'note' | 'choices' | string, by: string, label: string, title?: string, count?: number, because?: string,
 *   before: Record<string, any>, after: Record<string, any>, undo?: { path: string, body: object, was?: any, gone?: string[] }, merges?: boolean,
 *   deletedNote?: any, basedOn?: string[], made?: import('../../based-on.mjs').Made[] }} Change
 *   `because` says which rule did it. `undo` is a request for the rows of other features, with what that feature needs for it in `was`. The ids in `gone` leave the backups too when it can no longer be undone. `merges` with the one before it
 *   `deletedNote`, `basedOn` and `made` bring a note back as it was
 * @typedef {Omit<Change, 'after' | 'merges'> & { n: number, at: number, undone?: number, agent?: { id: string, name: string } }} Row
 *   `agent` is which one it was, when the person approved it
 */

/** Back to before the first. An undo that also checks what is there now, by `after` in its body, has to find the last one. */
function mergeUndo(last, change) {
  if (!last.undo?.body?.after || !change.undo?.body?.after) return { ...(last.undo ? { undo: last.undo } : {}), label: last.label };
  return { undo: { ...last.undo, body: { ...last.undo.body, after: change.undo.body.after } }, label: change.label };
}

/** Two agents are two. */
const isSameMaker = (a, b) => a.by === b.by && a.agent?.id === b.agent?.id;
const sameKeys = (a, b) => isDeepStrictEqual(Object.keys(a).sort(), Object.keys(b).sort());

/** @param {import('node:sqlite').DatabaseSync} db   Writing is for the caller to put in a transaction */
export function openJournal(db) {
  const add = db.prepare('INSERT INTO changes (at, data) VALUES (?, ?) RETURNING n');
  const put = db.prepare('UPDATE changes SET at = ?, data = ? WHERE n = ?');
  const drop = db.prepare('DELETE FROM changes WHERE n = ?');
  const read = db.prepare('SELECT n, at, data FROM changes ORDER BY n');
  /** @type {Map<number, Row>} Oldest first */
  const rows = new Map();
  function reload() {
    rows.clear();
    for (const { n, at, data } of read.all()) rows.set(Number(n), { n: Number(n), at, ...JSON.parse(String(data)) });
  }
  reload();

  function write({ n, at, ...data }) {
    put.run(at, JSON.stringify(data), n);
    rows.set(n, /** @type {Row} */ ({ n, at, ...data }));
  }
  function remove(n) {
    drop.run(n);
    rows.delete(n);
  }
  /** The last one that changed one of these and still counts. */
  const lastWith = (keys) => [...rows.values()].findLast((row) => !row.undone && keys.some((key) => Object.hasOwn(row.before, key)));
  const isBlocked = (row) => lastWith(Object.keys(row.before)) !== row;

  return {
    reload,
    get: (n) => rows.get(n),
    lastWith: (key) => lastWith([key]),

    /** Putting something back as it was is no new change. @param {Change} change @param {number} at */
    record({ after, merges, ...rest }, at) {
      const agent = rest.by === 'agent' ? currentAgent() : null;
      const change = { ...rest, agent: agent ? { id: agent.id, name: agent.name } : undefined };
      const keys = Object.keys(change.before);
      if (!keys.length || isDeepStrictEqual(change.before, after)) return;
      // One Undo takes back both, so it is one change.
      const same = change.undo && [...rows.values()].findLast((row) => !row.undone && isDeepStrictEqual(row.undo, change.undo));
      if (same) return void write({ ...same, ...change, at: same.at });
      const last = lastWith(keys);
      // Deleting is never just taking back that it was written: the text would be lost.
      const canUndo = last && !change.deletedNote && (isSameMaker(last, change) || ['person', 'ask'].includes(change.by));
      if (canUndo && sameKeys(last.before, change.before) && isDeepStrictEqual(last.before, after)) return void write({ ...last, undone: at });
      if (merges && last && isSameMaker(last, change) && last.kind === change.kind && sameKeys(last.before, change.before) && at - last.at < SAME_MS && at >= last.at) {
        return void write({ ...last, ...change, before: last.before, ...mergeUndo(last, change), at });
      }
      const { n } = add.get(at, JSON.stringify(change));
      rows.set(Number(n), { n: Number(n), at, ...change });
      if (rows.size > MAX_ROWS) remove(rows.keys().next().value);
    },

    /** Newest first. @param {number} at */
    list: (at) => [...rows.values()].reverse().filter((row) => row.at > at - CHANGES_DAYS * DAY_MS).map((row) => ({ ...row, isBlocked: !row.undone && isBlocked(row) })),

    /** The row, when it can be undone now. @param {number} n @returns {Row} */
    toUndo(n) {
      const row = rows.get(n);
      if (!row || row.undone) throw new CounterphaseError('This was undone already, or it is longer than 30 days ago.', 'not_found');
      if (isBlocked(row)) throw new CounterphaseError('Something later changed this too. Undo that one first.', 'conflict');
      return row;
    },
    /** Those that still count, without their words. @param {string} kind @param {{ withUndone?: boolean }} [options] @returns {{ n: number, keys: string[], undo: any }[]} */
    find: (kind, { withUndone = false } = {}) => [...rows.values()].filter((row) => row.kind === kind && (withUndone || !row.undone)).map(({ n, before, undo }) => ({ n, keys: Object.keys(before), undo })),
    setUndone: (n, at) => rows.has(n) && !rows.get(n).undone && write({ ...rows.get(n), undone: at }),
    remove,

    /** @param {number} at @returns {Row[]} */
    listOld: (at) => [...rows.values()].filter((row) => row.at <= at - CHANGES_DAYS * DAY_MS),

    /** These are gone for good, so nothing can be put back. @param {string[]} ids   Of items and notes, or whole keys */
    forget(ids) {
      if (!ids.length) return;
      const gone = new Set(ids);
      for (const row of [...rows.values()]) {
        const left = Object.entries(row.before).filter(([key]) => !gone.has(key) && !key.split(':').some((part) => gone.has(part)));
        if (left.length === Object.keys(row.before).length) continue;
        // The title can be of one that is gone.
        if (left.length) write({ ...row, before: Object.fromEntries(left), count: new Set(left.map(([key]) => key.split(':')[0])).size, title: undefined });
        else remove(row.n);
      }
    },

    /** Everything that a row is about. @returns {Set<string>} */
    mentions: () => new Set([...rows.values()].flatMap(({ before }) => Object.keys(before).flatMap((key) => key.split(':')))),

    /** Items that Undo would keep again: they were saved, pinned, for later or had a note. @returns {Set<string>} */
    held() {
      const ids = new Set();
      for (const { kind, undone, before } of rows.values()) {
        if (kind !== 'items' || undone) continue;
        for (const [key, value] of Object.entries(before)) {
          const [id, field] = key.split(':');
          if (field === 'status' ? value === 'later' : field !== 'read' && field !== 'savedBucket' && value) ids.add(id);
        }
      }
      return ids;
    },
  };
}
