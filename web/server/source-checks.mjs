/** When each source was last checked, in one form for feeds, accounts, mail and calendars. */
export { summarizeHealth } from '../src/state/connectivity.js';

/** Also a source that is checked every five minutes may miss a few rounds. */
const LEAST_OUTDATED_MS = 2 * 3_600_000;
/** After a start or a sleep, the network and the first round need a moment. */
const SETTLE_MS = 5 * 60_000;
const RETRY_SOON_MS = 60_000;
const TICK_MS = 30_000;

/**
 * What the store keeps about the checks of one source, under its address or source id.
 * @typedef {{ lastAttemptAt?: number, lastSuccessAt?: number, nextAttemptAt?: number, failures?: number, error?: string | null, isEarly?: boolean, needsAttention?: boolean, isNetwork?: boolean, failureKind?: 'auth' | 'network' | 'other' }} CheckStatus
 *   `isEarly` says that the last check failed only because the network was not back yet
 *
 * @typedef {{ id: string, title: string, type: string, everyMs: number }} CheckedSource
 * @typedef {{ id: string, title: string, type: string, state: 'ok' | 'checking' | 'waiting' | 'failed' | 'outdated',
 *   checkedAt: number | null, succeededAt: number | null, problem?: string, failureKind?: 'auth' | 'network' | 'other' }} SourceCheck
 *   `waiting` was never checked. `checking` is about to be checked after a start or a sleep, so nothing can be said yet
 */

/**
 * @param {CheckedSource} source
 * @param {CheckStatus | null} status
 * @param {{ at: number, awakeSince: number }} time
 * @returns {SourceCheck}
 */
export function judgeSource({ id, title, type, everyMs }, status, { at, awakeSince }) {
  const { lastAttemptAt = null, lastSuccessAt = null, nextAttemptAt = 0, isEarly, error, needsAttention, isNetwork, failureKind } = status || {};
  const isSettling = at - awakeSince < SETTLE_MS;
  const isOld = at - (lastSuccessAt ?? -Infinity) > Math.max(LEAST_OUTDATED_MS, 2 * everyMs);
  let state = 'ok';
  if (!lastAttemptAt) state = 'waiting';
  else if (error) {
    const isNext = lastAttemptAt < awakeSince && nextAttemptAt < awakeSince + SETTLE_MS;
    state = isSettling && lastSuccessAt && (isEarly || isNext) ? 'checking' : 'failed';
  }
  else if (isOld) state = isSettling ? 'checking' : 'outdated';
  const kind = error ? (failureKind || (needsAttention ? 'auth' : isNetwork ? 'network' : 'other')) : undefined;
  return { id, title, type, state, checkedAt: lastAttemptAt, succeededAt: lastSuccessAt, ...(error ? { problem: error, failureKind: kind } : {}) };
}

/**
 * The next state of a source after a failed check. Right after a start or a sleep the network may not be back, so a
 * source that worked before is tried again soon, and that does not count as another failure.
 *
 * @param {CheckStatus | null} before
 * @param {{ at: number, awakeSince: number, isNetwork: boolean, failureKind?: 'auth' | 'network' | 'other', error: string, delayOf: (failures: number) => number }} failure
 * @returns {CheckStatus}
 */
export function afterFailure(before, { at, awakeSince, isNetwork, failureKind, error, delayOf }) {
  const previous = before?.failures || 0;
  const isEarly = isNetwork && at - awakeSince < SETTLE_MS && Boolean(before?.lastSuccessAt) && previous <= 1;
  const failures = isEarly ? 1 : previous + 1;
  return {
    lastAttemptAt: at,
    nextAttemptAt: at + (isEarly ? RETRY_SOON_MS : delayOf(failures)),
    failures,
    error,
    isEarly,
    isNetwork: Boolean(isNetwork),
    failureKind: failureKind || (isNetwork ? 'network' : 'other'),
  };
}

/**
 * When the next source is due to be checked: the earliest of all, never before `at`. A source never checked is due now, and
 * one that asked to be left alone (cache or retry time) waits for that. Null without sources. See docs/SORTING-STATUS.md.
 * @param {(CheckStatus & { cacheUntil?: number, retryUntil?: number } | null | undefined)[]} statuses @param {number} at
 */
export function nextCheckAt(statuses, at) {
  if (!statuses.length) return null;
  const dueOf = (status) => (status?.lastAttemptAt ? Math.max(status.nextAttemptAt || 0, status.cacheUntil || 0, status.retryUntil || 0) : at);
  return Math.max(at, Math.min(...statuses.map(dueOf)));
}

/** Whether a site could not be reached at all, in contrast to one that gave a bad answer. */
export const isNetworkError = (err) => ['unreachable', 'timeout'].includes(err?.code);

/** Notices that the computer slept: the clock moved on and no timer ran. */
export function watchSleep({ now = Date.now, tickMs = TICK_MS } = {}) {
  let since = now();
  let seenAt = since;
  const awakeSince = () => {
    const at = now();
    if (at - seenAt > 4 * tickMs) since = at;
    seenAt = at;
    return since;
  };
  const timer = setInterval(awakeSince, tickMs);
  timer.unref();
  return { awakeSince, stop: () => clearInterval(timer) };
}
