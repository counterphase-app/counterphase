/**
 * Plain-English status line for X through Grok, shared between Setup's X row and the Feed empty state for source X.
 * Never shows a bare "Nothing from X" while X has never completed a look-up.
 */

const LOOKBACK_DAYS = 2;

function formatTime(atMs) {
  if (!Number.isFinite(atMs) || atMs <= 0) return '';
  try {
    return new Date(atMs).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    return '';
  }
}

/**
 * @param {any} x   `state.server?.x`
 * @param {{ socialOn?: boolean }} [options]
 * @returns {{ kind: 'running' | 'no_handles' | 'social_off' | 'budget' | 'auth' | 'error' | 'empty' | 'pending', text: string, showSettings: boolean, canRetry?: boolean, isError: boolean } | null}
 */
export function xStatusMessage(x, { socialOn = true } = {}) {
  if (!x?.enabled) return null;
  if (x.running) {
    return { kind: 'running', text: 'Looking up X now.', showSettings: false, isError: false };
  }
  const hasTargetLists = Array.isArray(x.people) || Array.isArray(x.topics);
  const hasPeople = Array.isArray(x.people) && x.people.length > 0;
  const hasTopics = Array.isArray(x.topics) && x.topics.some((t) => t && t.enabled !== false);
  if (hasTargetLists && !hasPeople && !hasTopics) {
    return { kind: 'no_handles', text: 'No X handles or topics chosen yet. Add accounts in X settings.', showSettings: true, isError: false };
  }
  if (!socialOn) {
    return { kind: 'social_off', text: 'Social is switched off. Switch it on in Settings to look up X.', showSettings: true, isError: false };
  }
  if (x.budget?.isStopped || x.lastErrorKind === 'budget') {
    return { kind: 'budget', text: 'Monthly X limit reached. Raise the limit or wait until next month in X settings.', showSettings: true, isError: true };
  }
  if (x.hasKey === false || x.lastErrorKind === 'auth') {
    if (x.hasKey === false) {
      return { kind: 'auth', text: 'No xAI key saved. Add your key in X settings.', showSettings: true, canRetry: false, isError: true };
    }
    const raw = typeof x.lastError === 'string' ? x.lastError.trim() : '';
    const detail = raw.replace(/^xAI returned \d{3}:\s*/i, '');
    const statusTag = Number.isInteger(x.lastErrorStatus) ? ` (${x.lastErrorStatus})` : '';
    const text = detail
      ? `Your xAI key was refused${statusTag}: ${detail}`
      : `Your xAI key was refused${statusTag}. Check or replace it in X settings.`;
    return { kind: 'auth', text, showSettings: true, canRetry: true, isError: true };
  }
  if (x.lastError) {
    const retry = formatTime(x.nextRetryAt);
    const kind = x.lastErrorKind;
    if (kind === 'network' || kind === 'server') {
      return {
        kind: 'error',
        text: retry ? `xAI did not answer: next try at ${retry}.` : 'xAI did not answer. Check X settings.',
        showSettings: true,
        canRetry: true,
        isError: true,
      };
    }
    if (kind === 'rate_limit') {
      return {
        kind: 'error',
        text: retry ? `xAI is busy right now: next try at ${retry}.` : 'xAI is busy right now. Try again later in X settings.',
        showSettings: true,
        canRetry: true,
        isError: true,
      };
    }
    return {
      kind: 'error',
      text: retry ? `${x.lastError} Next try at ${retry}.` : x.lastError,
      showSettings: true,
      canRetry: true,
      isError: true,
    };
  }
  const hasCompleted = Boolean(x.hasCompletedRun || x.lastPeopleRunAt > 0 || Object.values(x.lastTopicRuns || {}).some((at) => at > 0));
  if (hasCompleted) {
    const what = hasPeople ? 'these accounts' : 'these topics';
    return { kind: 'empty', text: `Nothing new from ${what} in the last ${LOOKBACK_DAYS} days.`, showSettings: true, isError: false };
  }
  return { kind: 'pending', text: 'Looking up X now.', showSettings: true, isError: false };
}
