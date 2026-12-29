/** What the person added or removed in the browser, their starred favourites, and where they stopped listening. */

import { LABS } from '../../../src/shared/labs.js';
import { readCatchUp, readFolded } from './catch-up.mjs';
import { readDiscoveryTopics } from './discovery.mjs';

/** @typedef {{ positionSec: number, lastPlayedAt: number, finished: boolean, finishedAt?: number, durationSec?: number }} PlaybackHistoryEntry */
/** @typedef {{ feeds: import('../../config.mjs').FeedConfig[], removedFeeds: string[], accounts: any[], discoveryTopics: ReturnType<typeof readDiscoveryTopics>, positions: Record<string, number>, positionsAt: Record<string, number>, watched: string[], history: Record<string, PlaybackHistoryEntry>, favourites: string[], favouritesRankHigher: boolean, prepareTranscripts: string[], catchUp: ReturnType<typeof readCatchUp>, catchUpFolded: string[] }} SourceSettings */

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const list = (value) => (Array.isArray(value) ? value : []);

function migrateHistory(saved, positions, positionsAt, watched) {
  const watchedSet = new Set(watched);
  /** @type {Record<string, PlaybackHistoryEntry>} */
  const history = {};
  if (isRecord(saved?.history)) {
    for (const [id, entry] of Object.entries(saved.history)) {
      if (!isRecord(entry)) continue;
      const positionSec = Number.isFinite(entry.positionSec) && entry.positionSec >= 0 ? Math.floor(entry.positionSec) : 0;
      const lastPlayedAt = Number.isFinite(entry.lastPlayedAt) && entry.lastPlayedAt >= 0 ? entry.lastPlayedAt : (positionsAt[id] || 0);
      const finished = Boolean(entry.finished || watchedSet.has(id));
      const finishedAt = Number.isFinite(entry.finishedAt) && entry.finishedAt > 0 ? entry.finishedAt : undefined;
      const durationSec = Number.isFinite(entry.durationSec) && entry.durationSec > 0 ? Math.round(entry.durationSec) : undefined;
      if (positionSec > 0 || finished || lastPlayedAt > 0) {
        history[id] = { positionSec, lastPlayedAt, finished, ...(finishedAt ? { finishedAt } : {}), ...(durationSec ? { durationSec } : {}) };
      }
    }
  }
  // Lossless migration: preserve every existing saved position and watched entry.
  for (const [id, sec] of Object.entries(positions)) {
    if (!Number.isFinite(sec) || sec < 1) continue;
    const at = positionsAt[id] || 0;
    const prev = history[id];
    if (!prev) {
      history[id] = { positionSec: Math.floor(sec), lastPlayedAt: at, finished: watchedSet.has(id) };
    } else if (!prev.finished && prev.positionSec === 0) {
      history[id] = { ...prev, positionSec: Math.floor(sec), lastPlayedAt: Math.max(prev.lastPlayedAt, at) };
    }
  }
  for (const id of watched) {
    if (!history[id]) {
      history[id] = { positionSec: 0, lastPlayedAt: positionsAt[id] || 0, finished: true };
    } else if (!history[id].finished) {
      history[id] = { ...history[id], finished: true };
    }
  }
  return history;
}

/** Case-insensitive deduplicated list of starred source or author names, preserving display casing. */
export function normalizeFavourites(items) {
  const seen = new Set();
  const out = [];
  for (const raw of list(items)) {
    if (typeof raw !== 'string') continue;
    const name = raw.trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** @param {import('../../contract.mjs').ModuleContext['settings']} file */
export async function openSettings(file) {
  const saved = await file.read();
  const positions = isRecord(saved?.positions) ? saved.positions : {};
  const positionsAt = isRecord(saved?.positionsAt) ? Object.fromEntries(Object.entries(saved.positionsAt).filter(([, at]) => Number.isFinite(at))) : {};
  const watched = list(saved?.watched).filter(id => typeof id === 'string');
  /** @type {SourceSettings} */
  let value = {
    feeds: list(saved?.feeds).filter((feed) => typeof feed?.url === 'string' && typeof feed?.title === 'string'),
    removedFeeds: list(saved?.removedFeeds).filter((url) => typeof url === 'string'),
    accounts: list(saved?.accounts).filter((account) => typeof account?.id === 'string'),
    discoveryTopics: readDiscoveryTopics(saved?.discoveryTopics),
    positions,
    /** When each position was saved, so that the newest comes first and an old one can be left out. */
    positionsAt,
    watched,
    history: migrateHistory(saved, positions, positionsAt, watched),
    favourites: normalizeFavourites(saved?.favourites),
    favouritesRankHigher: saved?.favouritesRankHigher !== false,
    catchUp: readCatchUp(saved?.catchUp),
    catchUpFolded: readFolded(saved?.catchUpFolded),
    /** The switches of Labs that the person turned on. Each is off until then, see src/shared/labs.js. */
    labs: LABS.map(({ id }) => id).filter((id) => list(saved?.labs).includes(id)),
    prepareTranscripts: [...new Set(list(saved?.prepareTranscripts).filter((url) => typeof url === 'string'))],
  };
  let queue = Promise.resolve();
  return {
    get value() {
      return value;
    },
    /** One change at a time. Memory changes only after the file is written. `change` may throw to refuse. */
    update(change) {
      const run = queue.then(async () => {
        const next = change(value);
        await file.write(next);
        value = next;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}
