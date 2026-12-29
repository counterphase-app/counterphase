/**
 * Why an AI call gave no usable answer. The kind decides what happens next:
 *
 * - `limit`      the person's own allowance is used up. Wait until `until`
 * - `attention`  the person has to do something, such as sign in. Never retried by itself
 * - `temporary`  the call never reached a model, so nothing was paid. Try later
 * - `unusable`   the call may have been paid for, so its items are not sent again by themselves
 * - `stopped`    Counterphase is closing
 * - `withdrawn`  an item became private before the call was made. Nothing was sent
 */
export class AiError extends Error {
  /**
   * @param {'limit' | 'attention' | 'temporary' | 'unusable' | 'stopped' | 'withdrawn'} kind
   * @param {string} message  Plain text for the person, without content or paths
   * @param {{ until?: number, windows?: import('./meter.mjs').Window[], isAccount?: boolean, daily?: boolean, reason?: string, failures?: number, step?: string }} [details]   `isAccount`: every model of this
   *   account has the same problem, such as a key that is refused. `failures`: the AI is paused after this many failed answers in a
   *   row, and `reason` says what went wrong; without it a `limit` is the provider's own
   */
  constructor(kind, message, { until, windows, daily = false, isAccount = kind === 'limit' && !daily, reason, pool, failures, step, usagePause } = {}) {
    super(message);
    this.name = 'AiError';
    this.kind = kind;
    this.until = until;
    this.windows = windows;
    this.isAccount = isAccount;
    this.daily = daily;
    this.reason = reason;
    if (failures) this.failures = failures;
    if (step) this.step = step;
    if (usagePause) this.usagePause = usagePause;
    /** For a refused daily slot: `subscription`, `decision` or `local`. */
    if (pool !== undefined) this.pool = pool;
  }
}

/** Why a request failed, as recorded for the diagnostic report. Codes only, never the message. */
export const FAILURE_REASONS = Object.freeze(['timeout', 'limit', 'auth', 'stopped', 'provider', 'rejected']);

/** What a caller aborts with when its own time is up, so that it is not taken for the person or the server stopping. */
export const timeUp = (message) => Object.assign(new Error(message), { isTimeout: true });

/**
 * @param {any} err
 * @param {{ signal?: AbortSignal }} [options]   The caller's signal. A program that it ends can only say that it was stopped
 */
export function failureReason(err, { signal } = {}) {
  const isLate = (one) => one?.name === 'TimeoutError' || one?.isTimeout === true;
  if (isLate(err) || signal?.aborted && isLate(signal.reason) || /took too long/i.test(err?.message || '')) return 'timeout';
  if (err?.kind === 'limit' || err?.reason === 'credit') return 'limit';
  if (['stopped', 'withdrawn'].includes(err?.kind) || err?.name === 'AbortError') return 'stopped';
  if (err?.kind === 'attention' && (err.reason === 'auth' || /sign(?:ed)? in|\bkey\b/i.test(err.message))) return 'auth';
  return 'provider';
}
