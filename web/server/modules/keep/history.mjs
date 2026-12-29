/**
 * What the person opened, played, saved or answered: title, source, link, date, a summary and what they did. It stays for
 * a year after the last time, also when the text is gone. So “that video I half watched last month” can be found.
 *
 * A record has what privacy.mjs needs to judge an item. So what is gone stays as private as it would be if it was here.
 */
import { itemType } from '../../../src/shared/itemType.js';
import { clip } from '../../text.mjs';
import { DAY_MS } from './limits.mjs';

export const HISTORY_DAYS = 365;
export const USES = Object.freeze(['opened', 'played', 'saved', 'answered']);
const MAX_SUMMARY = 400;
const FIELDS = ['title', 'author', 'sourceLabel', 'url', 'publishedAt', 'kind', 'module', 'sender', 'folder', 'thread', 'sourceId', 'feedUrl', 'alsoIn'];

/**
 * @typedef {{ id: string, at: number, title: string, summary?: string, summaryByAi?: boolean,
 *   did: { opened?: number, saved?: number, answered?: number, played?: { at: number, positionSec: number, durationSec?: number, isFinished: boolean } },
 *   [field: string]: any }} Kept
 */

const fold = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** @param {import('node:sqlite').DatabaseSync} db   Writing is for the caller to put in a transaction */
export function openHistory(db) {
  const put = db.prepare('INSERT INTO history (id, at, data) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at, data = excluded.data');
  const remove = db.prepare('DELETE FROM history WHERE id = ?');
  /** @type {Map<string, Kept>} */
  const known = new Map();
  const read = db.prepare('SELECT id, at, data FROM history');
  function reload() {
    known.clear();
    for (const { id, at, data } of read.all()) {
      const record = JSON.parse(String(data));
      if (record.summaryByAi) {
        delete record.summary;
        delete record.summaryByAi;
      }
      known.set(String(id), { id, at, ...record });
    }
  }
  reload();

  function write({ id, at, ...data }) {
    put.run(id, at, JSON.stringify(data));
    known.set(id, /** @type {Kept} */ ({ id, at, ...data }));
  }
  function forget(ids) {
    for (const id of ids) {
      remove.run(id);
      known.delete(id);
    }
  }

  return {
    /** @type {ReadonlyMap<string, Kept>} */
    all: known,
    reload,
    get: (id) => known.get(id),
    write,
    forget,

    /**
     * @param {any} item   As it is stored
     * @param {Partial<Record<typeof USES[number], any>>} did   `false` takes back what was done
     * @param {{ at: number, sourceLabel?: string, summary?: string, summaryByAi?: boolean }} more
     */
    note(item, did, { at, ...more }) {
      const before = known.get(item.id);
      const next = { ...before?.did };
      for (const [use, value] of Object.entries(did)) {
        if (value === false) delete next[use];
        else next[use] = value === true ? at : value;
      }
      if (!Object.keys(next).length) return before && forget([item.id]);
      const isNew = Object.values(did).some((value) => value !== false);
      return write({ ...before, ...about(item, more), id: item.id, at: isNew ? at : before?.at ?? at, did: next });
    },

    /** An episode or video that the person began and did not finish. */
    isUnfinished(id) {
      const played = known.get(id)?.did.played;
      return Boolean(played && !played.isFinished);
    },

    /** Every word has to be in it. Without words this gives everything. Newest first. @param {string} text */
    find(text) {
      const words = fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 12);
      return [...known.values()].filter((one) => {
        const all = fold([one.title, one.author, one.sourceLabel, one.summary, one.url].join(' '));
        return words.every((word) => all.includes(word));
      }).sort((a, b) => b.at - a.at);
    },

    /** @param {number} at @returns {string[]} */
    listOld: (at) => [...known.values()].filter((one) => one.at < at - HISTORY_DAYS * DAY_MS).map(({ id }) => id),
  };
}

function about(item, { sourceLabel, summary, summaryByAi }) {
  const fields = Object.fromEntries(FIELDS.filter((name) => item[name] !== undefined && item[name] !== '').map((name) => [name, item[name]]));
  return {
    ...fields,
    title: item.title,
    ...(sourceLabel ? { sourceLabel } : {}),
    ...((summaryByAi || itemType(item) === 'video') ? { summary: undefined, summaryByAi: undefined }
      : summary ? { summary: clip(summary, MAX_SUMMARY), summaryByAi: Boolean(summaryByAi) } : {}),
  };
}
