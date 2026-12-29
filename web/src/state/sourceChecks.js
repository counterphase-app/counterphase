/** One line about when the sources were last checked. The same words for the page and for an agent. */

/** More names than this would fill the screen of a phone. */
const MAX_NAMES = 3;

const some = (number) => `${number} ${number === 1 ? 'source' : 'sources'}`;

/** @param {number} time @param {number} now */
function clock(time, now) {
  const day = (at) => new Date(at).toLocaleDateString('en-CA');
  return new Date(time).toLocaleString('en-GB', { ...(day(time) === day(now) ? {} : { weekday: 'short', day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit' });
}

/**
 * The time is that of the source that was checked longest ago, so it holds for all of them.
 *
 * @param {{ title: string, state: 'ok' | 'checking' | 'waiting' | 'failed' | 'outdated', succeededAt: number | null }[]} sources
 * @param {{ now?: number, withNames?: boolean }} [options]
 * @returns {string}   Empty without sources
 */
export function describeChecks(sources, { now = Date.now(), withNames = true } = {}) {
  const inState = (...states) => sources.filter(({ state }) => states.includes(state));
  const names = (list) => {
    if (!withNames) return '';
    const left = list.length - MAX_NAMES;
    return `: ${list.slice(0, MAX_NAMES).map(({ title }) => title).join(', ')}${left > 0 ? ` and ${left} more` : ''}`;
  };
  const [failed, waiting, checking, ok] = [inState('failed', 'outdated'), inState('waiting'), inState('checking'), inState('ok')];
  const parts = [];
  if (failed.length) parts.push(`${some(failed.length)} could not be checked${names(failed)}.`);
  if (waiting.length) parts.push(`${some(waiting.length)} ${waiting.length === 1 ? 'waits for its' : 'wait for their'} first check${names(waiting)}.`);
  if (checking.length) parts.push(`Checking ${some(checking.length)} now.`);
  if (ok.length) {
    const at = clock(Math.min(...ok.map(({ succeededAt }) => succeededAt)), now);
    parts.push(parts.length ? `The other ${ok.length === 1 ? 'one was' : `${ok.length} were`} checked at ${at}.` : `Checked ${some(ok.length)} at ${at}.`);
  }
  return parts.join(' ');
}
