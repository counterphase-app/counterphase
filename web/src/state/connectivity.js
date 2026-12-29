/**
 * Shared connectivity and unified health summary for internet, accounts and AI.
 * Mirrors the Mac app's NeedsAHand / RootView / MailScheduler rules:
 * - Group transport failures under one calm offline line.
 * - Keep confirmed authentication / sign-in failures visible even during an outage.
 * - Distinguish exhausted credit, refused keys, temporary rate limits and backup takeover.
 * - A daily background limit alone does not trigger a root alert.
 */

/** True when the browser or the server's grouped source checks indicate no internet connection. */
export function isOfflineState(state) {
  if (state?.network?.offline) return true;
  if (state?.server?.health?.offline) return true;
  return false;
}

/**
 * Combines source checks, connected account status, AI status and browser connectivity into one calm health model.
 * @param {{
 *   checks?: Array<{ id: string, title: string, type: string, state: string, checkedAt: number | null, succeededAt: number | null, problem?: string, failureKind?: string }>,
 *   ai?: any,
 *   accounts?: Array<{ id?: string, type?: string, source: string, label: string, state?: string, message?: string, checkedAt?: number | null, aiAnswered?: boolean }>,
 *   browserOffline?: boolean,
 * }} input
 */
export function summarizeHealth({ checks = [], ai = null, accounts = [], browserOffline = false } = {}) {
  const byId = new Map(checks.map((c) => [c.id, c]));
  const netFailedChecks = checks.filter((c) => c.state === 'failed' && c.failureKind === 'network');
  const nonAuthAttempted = checks.filter((c) => c.checkedAt != null && c.failureKind !== 'auth');
  const latestNetFailAt = netFailedChecks.reduce((max, c) => Math.max(max, c.checkedAt || 0), 0);
  const recentSuccess = latestNetFailAt > 0 && checks.some((c) => c.state === 'ok' && (c.succeededAt || 0) >= latestNetFailAt);
  const aiOffline = ai?.reason === 'offline';

  // Outage heuristic: either browser reports offline, OR all attempted non-auth sources (at least 2) failed with
  // network errors and none succeeded since, OR at least 1 source + AI both failed with network errors.
  const serverOffline = (
    (netFailedChecks.length >= 2 && !recentSuccess && netFailedChecks.length === nonAuthAttempted.length)
    || (netFailedChecks.length >= 1 && aiOffline && !recentSuccess)
  );
  const offline = Boolean(browserOffline || serverOffline);

  /** @type {Array<{ id: string, type: string, source: string, label: string, kind: 'auth' | 'connection', message: string, checkedAt: number | null, aiAnswered: boolean, action: 'reconnect' | 'retry' }>} */
  const accountAlerts = [];
  for (const account of accounts) {
    const check = byId.get(account.source);
    const id = account.id || account.source.split(':').slice(1).join(':');
    const type = account.type || account.source.split(':')[0] || 'mail';
    const checkedAt = Number.isFinite(account.checkedAt) ? account.checkedAt : (Number.isFinite(check?.succeededAt) ? check.succeededAt : null);
    const isAuth = account.state === 'attention' || check?.failureKind === 'auth';
    if (isAuth) {
      // Confirmed sign-in failures always remain visible, even while offline.
      accountAlerts.push({
        id,
        type,
        source: account.source,
        label: account.label,
        kind: 'auth',
        message: account.message || check?.problem || 'Sign-in failed.',
        checkedAt,
        aiAnswered: Boolean(account.aiAnswered),
        action: 'reconnect',
      });
      continue;
    }
    const isConnFail = (account.state === 'waiting' && Boolean(account.message))
      || (check?.state === 'failed' && check?.failureKind !== 'auth');
    if (isConnFail && !offline) {
      accountAlerts.push({
        id,
        type,
        source: account.source,
        label: account.label,
        kind: 'connection',
        message: account.message || check?.problem || 'Could not be reached.',
        checkedAt,
        aiAnswered: Boolean(account.aiAnswered),
        action: 'retry',
      });
    }
  }

  let aiAlert = null;
  if (ai && !['none', 'unsupported', 'off', 'limit'].includes(ai.state)) {
    if (ai.helpsFor && ai.backupReason !== 'usage_pause') {
      aiAlert = {
        kind: 'backup',
        key: `backup:${ai.label || ''}:${ai.helpsFor}`,
        title: `Using ${ai.label || 'backup AI'} for now`,
        detail: ai.message || `${ai.helpsFor} is paused.`,
        resumesAt: ai.resumesAt ?? null,
        dismissible: true,
      };
    } else if (ai.state === 'attention' || ai.reason === 'credit' || ai.reason === 'auth') {
      const kind = ai.reason === 'credit' ? 'credit' : ai.reason === 'auth' ? 'auth' : 'attention';
      const title = kind === 'credit'
        ? `${ai.label || 'Your AI'} is out of credit`
        : kind === 'auth'
          ? (['Codex', 'Claude Code'].includes(ai.label) ? `Sign in to ${ai.label}` : `${ai.label || 'Your AI'} didn’t accept its key`)
          : `${ai.label || 'Your AI'} needs attention`;
      aiAlert = {
        kind,
        key: `ai:${kind}:${ai.label || ''}`,
        title,
        detail: ai.notice || ai.message || '',
        resumesAt: ai.resumesAt ?? null,
        dismissible: false,
      };
    } else if (ai.state === 'paused' && ai.reason !== 'usage_pause' && ai.notice && !(offline && ai.reason === 'offline')) {
      const kind = ai.reason === 'rate_limit' ? 'rate_limit' : 'paused';
      aiAlert = {
        kind,
        key: `ai:${kind}:${ai.label || ''}:${ai.resumesAt || ''}`,
        title: kind === 'rate_limit' ? `${ai.label || 'Your AI'} has reached a usage limit.` : `${ai.label || 'Your AI'} is paused`,
        detail: ai.notice || ai.message || '',
        resumesAt: ai.resumesAt ?? null,
        dismissible: true,
      };
    }
  }

  return {
    offline,
    serverOffline,
    browserOffline: Boolean(browserOffline),
    groupedCount: offline ? netFailedChecks.length : 0,
    accountAlerts,
    aiAlert,
  };
}
