/** Regular, polite checks of social accounts. One request at a time, and a server that asks for a pause gets it. */
import { CounterphaseError } from '../../errors.mjs';
import { afterFailure, isNetworkError } from '../../source-checks.mjs';
import { fetchPosts } from './social.mjs';

export const INTERVAL_MS = 30 * 60_000;
const MIN_MANUAL_INTERVAL_MS = 60_000;
const MAX_BACKOFF_MS = 24 * 60 * 60_000;

/**
 * @param {import('../../contract.mjs').ModuleContext} ctx
 * @param {() => import('./social.mjs').Account[]} listAccounts
 */
export function createPoller(ctx, listAccounts, { tickMs = 60_000 } = {}) {
  const abort = new AbortController();
  /** None while this part of Counterphase is off. What was on its way then is not kept. */
  const getAccounts = () => (ctx.store.choices.isOn('social') ? listAccounts() : []);
  /** @type {Map<string, number>} host -> time */
  const pauses = new Map();
  let queue = Promise.resolve();

  async function check(account) {
    const at = ctx.now();
    try {
      const { entries, pauseUntil } = await fetchPosts(account, { fetchFn: ctx.fetchFn, signal: abort.signal, now: at });
      pauses.set(account.host, pauseUntil);
      // It may have been removed while the answer was on its way.
      if (abort.signal.aborted || !getAccounts().some(({ id }) => id === account.id)) return;
      await ctx.store.upsertItems(account.id, entries);
      ctx.store.recordCheck(account.id, { lastAttemptAt: at, lastSuccessAt: at, nextAttemptAt: at + INTERVAL_MS, failures: 0, error: null });
    } catch (err) {
      if (abort.signal.aborted || !getAccounts().some(({ id }) => id === account.id)) return;
      if (err.code === 'storage_write') {
        ctx.onWarning(err.message);
        return false;
      }
      pauses.set(account.host, err.pauseUntil || 0);
      ctx.store.recordCheck(account.id, afterFailure(ctx.store.getFeedStatus(account.id), {
        at,
        awakeSince: ctx.awakeSince?.() ?? 0,
        isNetwork: isNetworkError(err),
        error: err instanceof CounterphaseError ? err.message : 'The posts could not be read.',
        delayOf: (failures) => Math.min(MAX_BACKOFF_MS, INTERVAL_MS * 2 ** Math.min(failures - 1, 6)),
      }));
    }
  }

  function refresh({ manual = false, only } = {}) {
    const run = queue.then(async () => {
      let failed = false;
      for (const account of getAccounts()) {
        if (abort.signal.aborted) return;
        if (only && account.id !== only) continue;
        const at = ctx.now();
        const status = ctx.store.getFeedStatus(account.id);
        const isDue = !status || (manual ? at - status.lastAttemptAt >= MIN_MANUAL_INTERVAL_MS : at >= status.nextAttemptAt);
        if (isDue && at >= (pauses.get(account.host) || 0)) {
          if (await check(account) === false) failed = true;
        }
      }
      return failed || getAccounts().some(({ id }) => (!only || id === only) && ctx.store.getFeedStatus(id)?.error);
    });
    queue = run.catch(() => {});
    return run;
  }

  const timer = setInterval(() => void refresh().catch(() => {}), tickMs);
  timer.unref();
  return {
    refresh,
    async stop() {
      clearInterval(timer);
      abort.abort();
      await queue;
    },
  };
}
