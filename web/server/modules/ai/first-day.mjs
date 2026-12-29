/** The first day with a sorter: no paced release, and the first Brief waits for sorting. */

/** No paced release for this long after setup finishes, or after a sorter is first chosen. */
export const FIRST_DAY_MS = 24 * 3_600_000;

/** Remembers when the current sorter was first seen chosen after setup. */
export function noteSorter(desk, { isFirstStart = true } = {}) {
  const { data, now } = desk;
  const fresh = !data.sortersChosenAt || typeof data.sortersChosenAt !== 'object';
  if (fresh) data.sortersChosenAt = {};
  if (desk.config.isSettingUp) return fresh;
  const sorter = desk.limits.candidates('read')[0];
  if (!sorter?.key) return fresh;
  if (Object.hasOwn(data.sortersChosenAt, sorter.key)) return fresh;
  // An install that had saved AI state before this was recorded is not on its first day with its current sorter.
  const at = fresh && (!isFirstStart || Object.keys(data.results || {}).length) ? 0 : now();
  data.sortersChosenAt[sorter.key] = at;
  // The first sorter of a new profile: its first backlog begins now. A later change of sorter has none.
  if (at > 0 && !data.firstBacklog && Object.keys(data.sortersChosenAt).length === 1) data.firstBacklog = { startedAt: at };
  return true;
}

/** The first 24 hours after setup finished, or after the current sorter was first chosen. */
export function isFirstDay(desk) {
  if (desk.config.isSettingUp) return false;
  const sorter = desk.limits.candidates('read')[0];
  const at = sorter?.key ? desk.data.sortersChosenAt?.[sorter.key] : undefined;
  return Number.isFinite(at) && at > 0 && desk.now() - at < FIRST_DAY_MS;
}

/**
 * Feed and Mail sorting over the newest 48 hours: `{ feed, mail, settled }`. `settled` is true when both have sorted
 * what they can now (or cannot go further, such as at a daily limit).
 * @param {any} desk
 */
export function sortingProgress(desk) {
  // The Brief can ask as soon as setup ends, before the sorting worker reads the new choices.
  if (noteSorter(desk)) {
    if (desk.saved?.save) void desk.saved.save();
    else desk.saved?.saveSoon?.();
  }
  const feed = desk.calls.firstPass({ wake: true });
  let mail = null;
  try { mail = desk.ctxMailFirstPass?.() || null; } catch { mail = null; }
  // `backlogDone`: the whole first backlog (both windows, not only 48 hours) is sorted, see `checkFirstBacklog`.
  // Null for a profile without one (an older install, or a later change of sorter).
  const backlogDone = desk.data.firstBacklog ? !desk.firstBacklog?.() && firstBacklogDoneAt(desk) !== null : null;
  const firstDay = isFirstDay(desk);
  // An empty queue while the initial source checks are running says nothing about what will need sorting.
  const checkedSources = !firstDay || desk.hasTriedAllFeeds();
  const paused = Boolean(feed.paused || mail?.paused);
  const feedWindowDone = feed.window ? Boolean(feed.window.done) : Boolean(feed.settled);
  const mailWindowDone = !mail || (mail.window ? Boolean(mail.window.done) : Boolean(mail.settled));
  const windowDone = checkedSources && !paused && feedWindowDone && mailWindowDone;
  return {
    feed,
    ...(mail ? { mail } : {}),
    settled: checkedSources && !paused && feed.settled && (!mail || mail.settled),
    paused,
    windowDone,
    firstDay,
    backlogDone,
  };
}

/**
 * The first backlog: from the end of setup until Feed and Mail have nothing waiting for a first result. Its sorting
 * requests do not count against the daily automatic total (attempts.mjs), and every real limit still applies.
 *
 * It ends at the first of:
 * - `sorted`: every followed feed was checked at least once since setup, Feed sorting has looked at what waits, and
 *   neither Feed nor Mail has had anything waiting for a first result for `FIRST_BACKLOG_QUIET_MS` without a break;
 * - `ceiling`: `FIRST_BACKLOG_CEILING` (400) sorting requests were kept out of the daily total;
 * - `time`: 24 hours after setup.
 * Recorded as `data.firstBacklog = { startedAt, doneAt?, reason?, quietSince? }`, saved with the AI's progress.
 */
export const FIRST_BACKLOG_QUIET_MS = 5 * 60_000;

const isTime = (value) => Number.isSafeInteger(value) && value >= 0;
export const isFirstBacklog = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  && isTime(value.startedAt) && value.startedAt > 0 && (value.doneAt === undefined || isTime(value.doneAt))
  && (value.quietSince === undefined || isTime(value.quietSince)) && (value.reason === undefined || typeof value.reason === 'string');

/**
 * Whether the first backlog goes on now; ends it when its time has come.
 * @param {{ data: any, now: () => number, saved?: { saveSoon?: () => void } }} desk
 * @param {{ feedWaiting: number, mailWaiting: number, hasLooked: boolean, triedAll: boolean, ceilingReached: boolean }} seen
 */
export function checkFirstBacklog(desk, { feedWaiting = 0, mailWaiting = 0, hasLooked = true, triedAll = true, ceilingReached = false } = {}) {
  const backlog = desk.data.firstBacklog;
  if (!backlog || backlog.doneAt !== undefined) return false;
  const at = desk.now();
  const end = (reason) => {
    backlog.doneAt = at;
    backlog.reason = reason;
    delete backlog.quietSince;
    desk.saved?.saveSoon?.();
    return false;
  };
  if (at - backlog.startedAt >= FIRST_DAY_MS) return end('time');
  if (ceilingReached) return end('ceiling');
  if (feedWaiting > 0 || mailWaiting > 0 || !hasLooked || !triedAll) {
    delete backlog.quietSince;
    return true;
  }
  backlog.quietSince ??= at;
  if (at - backlog.quietSince >= FIRST_BACKLOG_QUIET_MS) return end('sorted');
  return true;
}

/** When the first backlog ended, or null while it goes on or when this profile has none. */
export const firstBacklogDoneAt = (desk) => (Number.isFinite(desk.data.firstBacklog?.doneAt) ? desk.data.firstBacklog.doneAt : null);
