/**
 * What the person started and did not finish: podcasts and videos with a saved position, and texts with a saved place.
 * Newest first. Done and finished items drop off. The same rules serve the page, the Brief and the agents' tool.
 */
import { isStarted } from '../../reader/length.js';

/** The same share as the server uses for "finished" in its history. */
export const FINISHED_SHARE = 0.95;
/** The Brief offers to continue only what was played in the past week, as the Mac does. */
export const CONTINUE_DAYS = 7;
const DAY_MS = 86_400_000;

const isPlayable = (item) => item.kind === 'podcast' || item.kind === 'video';

/** @param {any} item */
export function isInProgress(item) {
  if (!item || item.status === 'done' || item.hiddenBy) return false;
  if (isPlayable(item)) {
    if (item.finished) return false;
    const at = item.positionSec;
    if (!(at >= 1)) return false;
    return !(item.durationSec > 0) || at < item.durationSec * FINISHED_SHARE;
  }
  return isStarted(item.readPlace);
}

/** When the person last got on with it, or 0 when that is not known. @param {any} item */
export const progressAt = (item) => (isPlayable(item) ? (item.lastPlayedAt || item.positionAt) : item.readPlaceAt) || 0;

/** How far, 0 to 1, or null when the length is not known. @param {any} item */
export function shareDone(item) {
  if (isPlayable(item)) return item.durationSec > 0 ? Math.min(1, item.positionSec / item.durationSec) : null;
  return item.readPlace?.progress ?? null;
}

/**
 * Comms' progress label: "{n} min left", or "Almost done" when under a minute or at 95% and above;
 * otherwise "{n}% read" (articles), "{n}% watched" (videos), or "{n}% played" (podcasts).
 * @param {any} item
 */
export function progressLabel(item) {
  if (isPlayable(item)) {
    if (Number.isFinite(item.durationSec) && item.durationSec > 0 && Number.isFinite(item.positionSec) && item.positionSec > 0) {
      const share = item.positionSec / item.durationSec;
      const leftSec = Math.max(0, item.durationSec - item.positionSec);
      return share >= FINISHED_SHARE || leftSec < 60 ? 'Almost done' : `${Math.round(leftSec / 60)} min left`;
    }
    const share = shareDone(item);
    if (share === null) return '';
    if (share >= FINISHED_SHARE) return 'Almost done';
    const pct = Math.max(1, Math.min(99, Math.round(share * 100)));
    return `${pct}% ${item.kind === 'video' ? 'watched' : 'played'}`;
  }
  const progress = item.readPlace?.progress;
  if (!(progress > 0)) return '';
  if (progress >= FINISHED_SHARE) return 'Almost done';
  if (Number.isFinite(item.readMinutes) && item.readMinutes > 0) {
    const leftMin = item.readMinutes * (1 - progress);
    return leftMin < 1 ? 'Almost done' : `${Math.round(leftMin)} min left`;
  }
  const pct = Math.max(1, Math.min(99, Math.round(progress * 100)));
  return `${pct}% read`;
}

/** @param {any[]} items */
export function inProgressItems(items) {
  return (items || [])
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => isInProgress(item))
    .sort((a, b) => progressAt(b.item) - progressAt(a.item) || a.index - b.index)
    .map(({ item }) => item);
}

/** @param {any} item */
export const isMediaInProgress = (item) => isInProgress(item) && isPlayable(item);

/** Started, unfinished podcasts and videos, newest played first. @param {any[]} items */
export function mediaInProgress(items) {
  return inProgressItems(items).filter(isPlayable);
}

/** When a podcast or video was last played or finished. @param {any} item */
export const historyAt = (item) => Math.max(item?.finishedAt || 0, item?.lastPlayedAt || 0, item?.positionAt || 0);

/** Any podcast or video started or finished, newest first (even if marked done). @param {any[]} items */
export function mediaHistoryItems(items) {
  return (items || [])
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item && !item.hiddenBy && isPlayable(item)
      && Boolean(item.finished || item.watched || item.positionSec >= 1 || item.lastPlayedAt > 0 || item.positionAt > 0))
    .sort((a, b) => historyAt(b.item) - historyAt(a.item) || a.index - b.index)
    .map(({ item }) => item);
}

const HISTORY_DAY_FMT = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });

function dayStart(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Group history entries by local calendar day: Today, Yesterday, formatted date, or Earlier. */
export function groupHistoryByDay(items, now = Date.now(), whenOf = historyAt) {
  const today = dayStart(now);
  const yesterday = today - DAY_MS;
  const groups = new Map();
  for (const item of items) {
    const at = whenOf(item);
    let key = 'earlier';
    let label = 'Earlier';
    if (at > 0) {
      const start = dayStart(at);
      key = String(start);
      if (start === today) label = 'Today';
      else if (start === yesterday) label = 'Yesterday';
      else label = HISTORY_DAY_FMT.format(new Date(start));
    }
    if (!groups.has(key)) groups.set(key, { key, label, items: [] });
    groups.get(key).items.push(item);
  }
  return [...groups.values()];
}

/**
 * The episode or video to offer in the Brief once the player is closed: the newest one played in the past week.
 * @param {{ items: any[], podcast?: { currentId?: string | null } }} state
 */
export function continueItem(state, now = Date.now()) {
  if (state.podcast?.currentId) return null;
  return inProgressItems(state.items).find((item) => isPlayable(item) && progressAt(item) >= now - CONTINUE_DAYS * DAY_MS) || null;
}
