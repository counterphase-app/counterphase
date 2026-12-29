/** Trending comes from the server, which counts and lets an AI check the names. Here is only what the list can show now. */
export const MIN_STORIES = 2;
export const MIN_SOURCES = 2;
export const COLLAPSED_TOPICS = 3;
export const MAX_SHOWN_TOPICS = 8;

/** @typedef {{ key: string, label: string, ids: string[], sources: string[], why?: string, new?: string, found?: boolean, reserve?: boolean }} Topic */

/**
 * @param {{ key: string, label: string, ids: string[], why?: string, new?: string, found?: boolean, reserve?: boolean }[]} topics   Of the server
 * @param {any[]} items   Of this edition
 * @param {string[]} [hidden]   Keys that the person does not want to see now
 * @returns {Topic[]}
 */
export function pickTopics(topics, items, hidden = []) {
  const byId = new Map(items.filter((item) => !item.private && !item.hiddenBy).map((item) => [item.id, item]));
  const all = topics
    .filter(({ key }) => !hidden.includes(key))
    .map(({ key, label, ids, why, new: freshNote, found, reserve }) => {
      const here = ids.filter((id) => byId.has(id));
      return {
        key,
        label,
        ids: here,
        sources: [...new Set(here.map((id) => byId.get(id).sourceLabel))],
        ...(why ? { why } : {}),
        ...(freshNote ? { new: freshNote } : {}),
        ...(found ? { found: true } : {}),
        ...(reserve ? { reserve: true } : {}),
      };
    })
    .filter(({ ids, sources }) => ids.length >= MIN_STORIES && sources.length >= MIN_SOURCES);
  // The server marks what it found by looking longer or looser: only for a page with fewer than three topics, and up to three.
  const sure = all.filter(({ reserve }) => !reserve);
  return [...sure, ...all.filter(({ reserve }) => reserve).slice(0, Math.max(0, COLLAPSED_TOPICS - sure.length))].slice(0, MAX_SHOWN_TOPICS);
}

/** Whether an AI is set up for "Find new". Matches Mac FeedInsightsModel. */
export function hasTrendingAi(state) {
  const ai = state.server?.ai;
  if (ai) return !['none', 'unsupported', 'off'].includes(ai.state);
  return Boolean(state.server?.trending?.hasAi);
}

/** "Updated just now", "Updated 12 min ago", "Updated 3 h ago", matching Mac FeedTrendCadence. */
export function updatedLine(updatedAt, now = Date.now()) {
  if (!updatedAt || !Number.isFinite(updatedAt)) return '';
  const mins = Math.floor(Math.max(0, now - updatedAt) / 60_000);
  if (mins < 1) return 'Updated just now';
  if (mins < 60) return `Updated ${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `Updated ${hours} h ago`;
  return `Updated ${Math.floor(hours / 24)} days ago`;
}
