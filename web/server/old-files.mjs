/**
 * Until December 2026 everything was kept in JSON files. They are read once, and stay for two weeks so that going back
 * to the previous version works.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { forgetLearnt, forgetMade } from './modules/ai/forget.mjs';
import { forgetMarks } from './modules/reading/marks.mjs';
import { JsonFile } from './storage.mjs';

export const ITEMS_FORMAT = 'counterphase-server-items-1';
export const STATE_FORMAT = 'counterphase-server-state-1';
const KEEP_MS = 14 * 86_400_000;
const NAMES = ['items.json', 'state.json'];
/** Read by the AI feature itself. */
const AI_FILE = path.join('modules', 'ai.json');

const SOURCES_FILE = path.join('modules', 'sources.json');

/** What was learnt about people and senders, with the account and the mail of each. */
const LEARNT_FILES = ['mail-learning.json', 'people.json'].map((name) => path.join('modules', name));

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** @param {{ dataDir: string, now: () => number }} options */
export function createOldFiles({ dataDir, now }) {
  const files = {
    'items.json': new JsonFile(path.join(dataDir, 'items.json'), {
      validate: (value) => value.format === ITEMS_FORMAT && Array.isArray(value.items) && isRecord(value.feeds), now,
    }),
    'state.json': new JsonFile(path.join(dataDir, 'state.json'), {
      validate: (value) => value.format === STATE_FORMAT && isRecord(value.items) && isRecord(value.notes), now,
    }),
  };
  const checksum = async (name) => {
    const bytes = await fs.readFile(path.join(dataDir, name)).catch((err) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    return bytes && crypto.createHash('sha256').update(bytes).digest('hex');
  };

  return {
    /**
     * What is in the files that were not read before, or that an older version changed since. Null when there is nothing.
     * @param {Record<string, string>} seen  Checksums of what was read before
     */
    async read(seen) {
      const found = { checksums: { ...seen }, quarantined: [], items: [], feeds: {}, states: {}, notes: {} };
      let isNew = false;
      for (const name of NAMES) {
        const sum = await checksum(name);
        if (!sum || sum === seen[name]) continue;
        const value = await files[name].read();
        if (!value) {
          if (files[name].quarantinedTo) found.quarantined.push(files[name].quarantinedTo);
          continue;
        }
        isNew = true;
        found.checksums[name] = sum;
        if (name === 'items.json') Object.assign(found, { items: value.items, feeds: value.feeds });
        else Object.assign(found, { states: value.items, notes: value.notes });
      }
      return isNew || found.quarantined.length ? { ...found, isNew } : null;
    },

    /** After a deletion has been made in the files with `eraseFromFiles`, so that they are not read as new. */
    checksums: async () => Object.fromEntries((await Promise.all(NAMES.map(async (name) => [name, await checksum(name)]))).filter(([, sum]) => sum)),

    /** @param {number} movedAt */
    async removeAfterTwoWeeks(movedAt) {
      if (now() - movedAt < KEEP_MS) return false;
      for (const name of [...NAMES, AI_FILE]) await fs.rm(path.join(dataDir, name), { force: true });
      return true;
    },
  };
}

/**
 * @typedef {{ ids: string[], sources: string[], made?: string[], closed?: string[], learning?: string[], history?: boolean }} Deleted
 *   `ids` are items and notes, and `sources` what they came from. `made` are items that stay, and `closed` their sources:
 *   of these goes only what an AI made or learnt. `history` is everything the person did with items.
 *   `learning` is what they let go of on “Your algorithm”. `highlights` are those that are there now. They stay, also when their item is gone
 */

/** Leaves out every record that `isGone`, however deep, and everything that is kept by the id of something that is gone. */
function withoutTraces(value, isGone, ids) {
  if (Array.isArray(value)) return value.filter((one) => !isRecord(one) || !isGone(one)).map((one) => withoutTraces(one, isGone, ids));
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key, one]) => !ids.has(key) && (!isRecord(one) || !isGone(one))).map(([key, one]) => [key, withoutTraces(one, isGone, ids)]));
}

/**
 * Take deleted items and notes out of the JSON files of one folder. A file that is not there or cannot be read is left.
 *
 * @param {string} dir
 * @param {Deleted} deleted
 * @param {{ isCopy?: boolean }} [options]   Not the folder that the server works in
 */
export async function eraseFromFiles(dir, { ids, sources, made = [], closed = [], learning = [], highlights = [], taskApps = [] }, { isCopy = false } = {}) {
  const gone = new Set(ids);
  const without = (record = {}) => Object.fromEntries(Object.entries(record).filter(([id]) => !gone.has(id)));
  const changes = {
    'items.json': (value) => ({ ...value, items: value.items.filter(({ id }) => !gone.has(id)) }),
    'state.json': (value) => ({ ...value, items: without(value.items), notes: without(value.notes) }),
    [AI_FILE]: (value) => {
      const next = structuredClone(value);
      forgetMade(next, { isGone: (id) => gone.has(id) || made.includes(id), isGoneSource: (key) => sources.includes(key) || closed.includes(key) });
      forgetLearnt(next, learning);
      return next;
    },
    // Where the person stopped, and accounts that they removed. The feature itself does this for the file in use.
    ...(isCopy ? { ...Object.fromEntries(LEARNT_FILES.map((name) => [name, (value) => withoutTraces(value, (one) => sources.includes(one.sourceId) || sources.includes(one.source) || ['id', 'itemId', 'refId'].some((field) => gone.has(one[field])), gone)])), [path.join('modules', 'reading.json')]: (value) => forgetMarks(value, gone, { isKept: (id) => highlights.includes(id) }), [SOURCES_FILE]: (value) => ({
      ...value, positions: without(value.positions), positionsAt: without(value.positionsAt), history: without(value.history),
      watched: (value.watched || []).filter((id) => !gone.has(id)), accounts: (value.accounts || []).filter(({ id }) => !sources.includes(id)),
    }), ...(taskApps.length ? { [path.join('modules', 'task-apps.json')]: (value) => ({
      ...value, proposals: [], ...Object.fromEntries(taskApps.filter((one) => value[one]).map((one) => [one, { ...value[one], connected: false, firstName: '', projects: [], lists: [], tasks: [], privateRemoteIds: [], linkedByRemoteId: {} }])),
    }) } : {}) } : {}),
  };
  for (const [name, change] of Object.entries(changes)) {
    let before;
    let after;
    try {
      before = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
      after = change(before);
    } catch {
      continue;
    }
    if (JSON.stringify(after) !== JSON.stringify(before)) await new JsonFile(path.join(dir, name)).write(after);
  }
}
