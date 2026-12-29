/**
 * Lanes for automatic sorting through a subscription CLI (Claude Code, Codex): up to `CLI_CONCURRENCY` requests at
 * once, shared by Feed and Mail. A free lane goes to the job that did not have the last one, so both lists are
 * sorted from the top at the same time. After a rate-limit or overload answer the CLI gets one lane for
 * `LANE_BACKOFF_MS`. Other providers do not use lanes: local models and cloud keys send one request per job, and a
 * decision sorter has its own `DECISION_CONCURRENCY`.
 */
import { CLI_CONCURRENCY, LANE_BACKOFF_MS } from './attempts.mjs';
import { classifyAiPauseReason } from './limits.mjs';

/** A subscription CLI that may sort several requests at once. */
export const usesLanes = (ai) => Boolean(ai?.isCli && !ai.isLocal && !ai.decision && ['claude', 'codex'].includes(ai.account));

/** A rate-limit or overload answer, as opposed to the daily allowance or any other problem. */
export function isOverload(err) {
  if (!err || err.daily) return false;
  const text = `${err.message || ''}`;
  return /overload|over capacity|529|503|too many requests|rate.?limit/i.test(text)
    || (err.kind === 'limit' && classifyAiPauseReason(err, err.message) === 'rate_limit');
}

/** @param {{ now: () => number }} options */
export function createLanes({ now }) {
  const accounts = new Map();
  const of = (ai) => {
    if (!accounts.has(ai.account)) accounts.set(ai.account, { busy: 0, backoffUntil: 0, last: null, waiting: [], held: new Map() });
    return accounts.get(ai.account);
  };

  /** How many requests may run at once for this provider: `Infinity` when it does not use lanes. */
  function capacity(ai) {
    if (!usesLanes(ai)) return Infinity;
    return of(ai).backoffUntil > now() ? 1 : CLI_CONCURRENCY;
  }

  function grant(lane, ai) {
    while (lane.waiting.length && lane.busy < capacity(ai)) {
      // The other job first, when it waits.
      const index = Math.max(0, lane.waiting.findIndex(({ job }) => job !== lane.last));
      const [next] = lane.waiting.splice(index, 1);
      if (next.signal?.aborted) continue;
      lane.busy += 1;
      lane.last = next.job;
      lane.held.set(next.job, (lane.held.get(next.job) || 0) + 1);
      next.resolve(release(lane, ai, next.job));
    }
  }

  function release(lane, ai, job) {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      lane.busy = Math.max(0, lane.busy - 1);
      lane.held.set(job, Math.max(0, (lane.held.get(job) || 0) - 1));
      grant(lane, ai);
    };
  }

  /**
   * Waits for a lane. @returns {Promise<() => void>} the release; call it when the request is over.
   * @param {any} ai @param {string} job @param {AbortSignal} [signal]
   */
  function acquire(ai, job, signal) {
    if (!usesLanes(ai)) return Promise.resolve(() => {});
    const lane = of(ai);
    return new Promise((resolve, reject) => {
      const entry = { job, signal, resolve };
      lane.waiting.push(entry);
      signal?.addEventListener('abort', () => {
        const index = lane.waiting.indexOf(entry);
        if (index >= 0) lane.waiting.splice(index, 1);
        reject(signal.reason);
      }, { once: true });
      grant(lane, ai);
    });
  }

  /** After a rate-limit or overload answer: one lane for a while. */
  function noteProblem(ai, err) {
    if (!usesLanes(ai) || !isOverload(err)) return;
    of(ai).backoffUntil = now() + LANE_BACKOFF_MS;
  }

  /** Whether a job waits for a lane while only the other one has them: Feed behind Mail, or Mail behind Feed. */
  function isBehind(ai, job) {
    if (!usesLanes(ai)) return false;
    const { waiting, held } = of(ai);
    return !held.get(job) && waiting.some((entry) => entry.job === job) && [...held].some(([other, n]) => other !== job && n > 0);
  }

  /** For status and tests. */
  const backoffUntil = (ai) => (usesLanes(ai) ? of(ai).backoffUntil : 0);
  const busy = (ai) => (usesLanes(ai) ? of(ai).busy : 0);

  return { capacity, acquire, isBehind, noteProblem, backoffUntil, busy };
}
