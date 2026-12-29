import { reopenInstruction } from '../shared/reopen.js';
import { escapeHtml } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { listLine, sortingJobsOf, sortingTotals, stageOf, usagePauseDetail } from '../shared/sortingStatus.js';
import { briefJustReady } from './sortingWatch.js';
import { UPDATE_COMMAND, UPDATE_WORDS } from '../shared/updates.js';
import { mailTime } from '../places/mail/list.js';
import { summarizeHealth } from '../state/connectivity.js';

export function renderLiveBanner(state) {
  const isRefreshing = state.live?.status === 'refreshing' || state.live?.status === 'connecting';
  const updatedLabel = state.live?.lastUpdatedLabel;
  const metaParts = [
    updatedLabel ? `Updated ${updatedLabel}` : 'Connecting…',
    'Refreshes every 60s when visible',
  ];
  return `
    <section class="snapshot-banner live-banner" role="region" aria-label="Live local reader status">
      <div class="snapshot-banner-copy">
        <div class="snapshot-banner-title">
          <span class="live-dot" aria-hidden="true"></span>
          <strong>Live from Mac · Read-only in memory</strong>
          <span class="snapshot-meta mono">${escapeHtml(metaParts.join(' · '))}</span>
        </div>
        <p class="snapshot-banner-sub">
          Never saved to browser storage and never sent to external services. Actions stay in Counterphase on your Mac.
        </p>
      </div>
      <div class="snapshot-banner-actions">
        <button type="button" class="pill-btn compact" data-action="live-refresh" ${isRefreshing ? 'disabled' : ''}>
          ${iconSvg('reset', 13)}
          <span>${isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
        </button>
        <button type="button" class="disconnect-pill compact-pill" data-action="live-disconnect">
          ${iconSvg('power', 13)}
          <span>Disconnect</span>
        </button>
      </div>
    </section>
  `;
}

export function renderLiveDisconnectedState(state) {
  const title = state.live?.disconnectTitle || 'Disconnected from Counterphase';
  const message =
    state.live?.disconnectMessage ||
    'Live reader data has been cleared from browser memory.';
  return `
    <section class="live-disconnected-card" role="status" aria-live="polite">
      <div class="live-disconnected-head">
        <span class="live-disconnected-ic" aria-hidden="true">${iconSvg('power', 20)}</span>
        <div>
          <h2>${escapeHtml(title)}</h2>
          <p class="live-disconnected-badge">All snapshot data has been cleared from browser memory</p>
        </div>
      </div>
      <p class="live-disconnected-copy">${escapeHtml(message)}</p>
      <div class="live-disconnected-next">
        <div class="sub-kicker">START A NEW SESSION</div>
        <p>Copy local reader access in Counterphase on your Mac, then run:</p>
        <pre class="live-cmd mono">pbpaste | node web/live-reader.mjs</pre>
      </div>
    </section>
  `;
}

export function renderSnapshotBanner(state) {
  const fileName = state.info.fileName || 'snapshot.json';
  const formatLabel = state.info.formatLabel || 'Counterphase snapshot';
  return `
    <section class="snapshot-banner" role="region" aria-label="Imported local snapshot status">
      <div class="snapshot-banner-copy">
        <div class="snapshot-banner-title">
          <span class="snapshot-dot" aria-hidden="true"></span>
          <strong>Local snapshot · Read-only in memory</strong>
          <span class="snapshot-meta mono">${escapeHtml(fileName)} · ${escapeHtml(formatLabel)}</span>
        </div>
        <p class="snapshot-banner-sub">
          Not saved to browser storage and never sent over any network. Your synthetic demo data stays untouched.
        </p>
      </div>
      <div class="snapshot-banner-actions">
        <button type="button" class="pill-btn compact" data-action="trigger-import">
          ${iconSvg('upload', 13)}
          <span>Import another</span>
        </button>
        <button type="button" class="primary-pill compact-pill" data-action="return-to-demo">
          ${iconSvg('back', 13)}
          <span>Return to demo</span>
        </button>
      </div>
    </section>
  `;
}

export function renderSnapshotError(message) {
  return `
    <section class="snapshot-error" role="alert">
      <div class="snapshot-error-text">
        <strong>Snapshot could not be imported:</strong> ${escapeHtml(message)}
      </div>
      <button type="button" class="text-btn" data-action="dismiss-snapshot-error" aria-label="Dismiss import error">Dismiss</button>
    </section>
  `;
}

export function renderServerProblem(message, accessLost = false, openCommand = null) {
  return `
    <section class="snapshot-error" role="alert">
      <div class="snapshot-error-text">${escapeHtml(message)} ${escapeHtml(reopenInstruction(openCommand))}</div>
      ${accessLost ? '' : '<button type="button" class="text-btn" data-action="server-refresh">Try again</button>'}
    </section>
  `;
}

export function renderBuildReloadBanner(state) {
  if (!state.server?.buildUpdateAvailable) return '';
  return `
    <section class="update-banner" role="status" aria-label="New Counterphase build ready">
      <div class="update-banner-copy">
        <span class="update-banner-text">A new version of Counterphase is running. Reload when you finish what you’re writing.</span>
      </div>
      <div class="update-banner-actions">
        <button type="button" class="pill-btn compact" data-action="reload-page">Reload now</button>
      </div>
    </section>
  `;
}

/**
 * Quiet top-bar update notice: a compact pill that opens a one-click sheet with version,
 * signed "What's new" text/link, "How to update" with the exact command for this install + Copy,
 * and Later to hide until the next version. Never triggers an automatic update.
 */
export function renderTopBarUpdateNotice(state) {
  const updates = state.server?.updates;
  if (!updates?.showBanner || !updates.availableVersion) return '';
  const open = Boolean(state.updates?.showCommand);
  const copied = Boolean(state.updates?.copied);
  const command = updates.command || UPDATE_COMMAND;
  const hasNotes = Boolean(updates.notes || updates.notesUrl);
  return `
    <div class="upd-wrap" data-part="update-notice">
      <button type="button" class="upd-pill${open ? ' is-open' : ''}" data-action="update-show-command" aria-expanded="${open}" aria-haspopup="dialog" aria-label="${escapeHtml(UPDATE_WORDS.available(updates.availableVersion))}">
        <span class="upd-dot" aria-hidden="true"></span>
        <span>${escapeHtml(UPDATE_WORDS.pillLabel(updates.availableVersion))}</span>
      </button>
      ${open ? `
        <section class="upd-pop" role="dialog" aria-label="${escapeHtml(UPDATE_WORDS.bannerAriaLabel)}">
          <div class="upd-pop-head">
            <span class="upd-pop-title">${escapeHtml(UPDATE_WORDS.available(updates.availableVersion))}</span>
            <button type="button" class="text-btn" data-action="update-later">${escapeHtml(UPDATE_WORDS.later)}</button>
          </div>
          ${hasNotes ? `
            <div class="upd-pop-section">
              <div class="upd-pop-label">${escapeHtml(UPDATE_WORDS.whatsNew)}</div>
              ${updates.notes ? `<p class="upd-pop-notes">${escapeHtml(updates.notes)}</p>` : ''}
              ${updates.notesUrl ? `<a class="update-banner-link" href="${escapeHtml(updates.notesUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(updates.notes ? UPDATE_WORDS.fullNotes : UPDATE_WORDS.whatsNew)}</a>` : ''}
            </div>` : ''}
          <div class="upd-pop-section">
            <div class="upd-pop-label">${escapeHtml(UPDATE_WORDS.howToUpdate)}</div>
            <div class="upd-pop-cmd">
              <code class="mono">${escapeHtml(command)}</code>
              <button type="button" class="pill-btn compact" data-action="update-copy">${escapeHtml(copied ? UPDATE_WORDS.copied : UPDATE_WORDS.copy)}</button>
            </div>
          </div>
          <p class="upd-pop-foot">${escapeHtml(UPDATE_WORDS.noAutoUpdate)}</p>
        </section>` : ''}
    </div>`;
}

export function renderUpdateBanner(state) {
  return renderBuildReloadBanner(state) || renderTopBarUpdateNotice(state);
}

/** Computes unified health from current browser connectivity and latest server snapshot. */
export function currentHealth(state) {
  const accounts = [
    ...(state.server?.mail?.list || []),
    ...(state.server?.calendar?.list || []),
  ];
  const computed = summarizeHealth({
    checks: state.server?.checks || [],
    ai: state.server?.ai || null,
    accounts,
    browserOffline: Boolean(state.network?.offline),
  });
  if (state.server?.health?.serverOffline && !computed.serverOffline) {
    return { ...computed, serverOffline: true, offline: true, groupedCount: state.server.health.groupedCount || computed.groupedCount };
  }
  return computed;
}

function checkedNote(checkedAt) {
  return Number.isFinite(checkedAt) ? `Last checked ${mailTime(checkedAt, new Date(), true)}.` : 'Not checked yet.';
}

function renderAuthStrip(alert) {
  return `
    <section class="health-banner is-account is-auth" role="status" data-health="account" data-account-id="${escapeHtml(alert.id)}">
      <div class="health-banner-copy">
        <span class="health-banner-text"><strong>${escapeHtml(alert.label)}: sign in again</strong></span>
      </div>
      <div class="health-banner-actions">
        <button type="button" class="pill-btn compact" data-action="account-reconnect" data-id="${escapeHtml(alert.id)}" data-type="${escapeHtml(alert.type)}" data-label="${escapeHtml(alert.label)}" data-answered="${alert.aiAnswered ? 'yes' : ''}">Reconnect</button>
      </div>
    </section>
  `;
}

function renderOfflineStrip(health, queuedCount) {
  const queueText = queuedCount ? ` ${queuedCount === 1 ? '1 message waiting to send.' : `${queuedCount} messages waiting to send.`}` : '';
  const tail = health.groupedCount > 1 ? ` ${health.groupedCount} sources paused.` : ' Sync resumes when you’re back online.';
  return `
    <section class="health-banner is-offline" role="status" aria-live="polite" data-health="offline">
      <div class="health-banner-copy">
        <span class="health-banner-text"><strong>Offline.</strong> Showing what was saved.${escapeHtml(tail)}${escapeHtml(queueText)}</span>
      </div>
      <div class="health-banner-actions">
        <button type="button" class="text-btn" data-action="connectivity-retry">Try again</button>
      </div>
    </section>
  `;
}

function renderConnectionStrip(alert) {
  const meta = checkedNote(alert.checkedAt);
  return `
    <section class="health-banner is-account" role="status" data-health="account" data-account-id="${escapeHtml(alert.id)}">
      <div class="health-banner-copy">
        <span class="health-banner-text"><strong>Can’t reach ${escapeHtml(alert.label)}</strong></span>
        <span class="health-banner-meta">${escapeHtml(meta)}</span>
      </div>
      <div class="health-banner-actions">
        <button type="button" class="text-btn" data-action="account-retry" data-id="${escapeHtml(alert.id)}" data-type="${escapeHtml(alert.type)}">Try again</button>
      </div>
    </section>
  `;
}

function renderAiStrip(aiAlert, now) {
  const retry = new Date(aiAlert.resumesAt);
  const hasRetry = Number.isFinite(aiAlert.resumesAt) && retry.getTime() > now;
  const sameDay = retry.toDateString() === new Date(now).toDateString();
  const resumeText = aiAlert.kind === 'rate_limit' && hasRetry
    ? ` Next try ${sameDay ? '' : retry.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' '}at ${retry.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.` : '';
  const detail = aiAlert.kind === 'rate_limit' ? '' : (aiAlert.detail ? ` — ${escapeHtml(aiAlert.detail)}` : '');
  return `
    <section class="health-banner is-ai" role="status" data-health="ai" data-ai-kind="${escapeHtml(aiAlert.kind)}">
      <div class="health-banner-copy">
        <span class="health-banner-text"><strong>${escapeHtml(aiAlert.title)}</strong>${detail}${escapeHtml(resumeText)}</span>
      </div>
      <div class="health-banner-actions">
        <button type="button" class="text-btn" data-action="open-ai">AI settings</button>
        ${aiAlert.dismissible ? `<button type="button" class="text-btn" data-action="dismiss-ai-banner" data-id="${escapeHtml(aiAlert.key)}">Dismiss</button>` : ''}
      </div>
    </section>
  `;
}

function renderBackOnlineStrip() {
  return `
    <section class="health-banner is-online" role="status" aria-live="polite" data-health="online">
      <div class="health-banner-copy">
        <span class="health-banner-text"><strong>Back online.</strong> Checking for updates…</span>
      </div>
    </section>
  `;
}

/**
 * Unified calm status strip for internet, accounts (with Reconnect / Retry) and AI pauses, visible on every screen.
 * At most one strip is shown at a time; lower-priority notices wait until higher-priority ones clear.
 * Priority: sign-in needed > offline > account unreachable > AI alert > back online.
 */
export function renderHealthBanners(state, now = Date.now(), { includeBackOnline = true, includeRecovery = true } = {}) {
  if (!state.isServerMode || !state.ready || state.server?.problem) return '';
  const health = currentHealth(state);
  const authAlert = health.accountAlerts.find((one) => one.kind === 'auth');
  if (includeRecovery && authAlert) return renderAuthStrip(authAlert);

  if (health.offline) {
    const queuedCount = (state.server?.mail?.writing || []).filter((one) => one.state === 'queued').length;
    return renderOfflineStrip(health, queuedCount);
  }

  const connAlert = health.accountAlerts.find((one) => one.kind === 'connection');
  if (includeRecovery && connAlert) return renderConnectionStrip(connAlert);

  const aiAlert = health.aiAlert;
  if (includeRecovery && aiAlert && (!aiAlert.dismissible || state.network?.dismissedAiKey !== aiAlert.key)) {
    if (aiAlert.kind === 'rate_limit' && Number.isFinite(aiAlert.resumesAt) && aiAlert.resumesAt <= now) return '';
    return renderAiStrip(aiAlert, now);
  }

  if (includeBackOnline && (state.network?.backOnlineUntil || 0) > now) {
    return renderBackOnlineStrip();
  }

  return '';
}

/**
 * Quiet one-line progress bar after Setup: sits below the top bar across Feed and other places
 * until the first Brief is opened or the bar is dismissed. Keeps its height on the current view
 * when dismissed so dismissing never causes a layout jump.
 */
export function renderFirstBriefBar(state, now = Date.now()) {
  if (!state.isServerMode || !state.ready || state.start?.isOpen) return '';
  if (state.firstBriefOpened) return '';
  if (state.firstBriefBarDismissed && !state.firstBriefBarJustDismissed) return '';
  const startedAt = Number(state.firstBriefPreparation) || 0;
  const hasStart = Boolean(startedAt && now - startedAt <= 86_400_000);
  const edition = state.server?.brief?.edition;
  const { feed, mail, firstRun } = sortingJobsOf(state.server);
  const justReady = briefJustReady(now);
  if (!hasStart && !firstRun && !justReady) return '';
  // The header pill has the count; on the Feed its own line says what sorting does.
  const { sorted, total } = sortingTotals([feed, mail], now);
  const sorting = [feed, mail].filter(Boolean);
  const sortingGoing = sorting.some((job) => ['working', 'waiting'].includes(stageOf(job, now)));
  const pausedJob = edition?.state !== 'writing' && firstRun?.state !== 'writing' && !sortingGoing
    ? sorting.find((job) => stageOf(job, now) === 'paused') || null
    : null;
  const writingPause = !pausedJob && !sortingGoing && edition?.state !== 'writing' && firstRun?.state !== 'writing'
    && edition?.writingPaused
    ? edition.writingPaused
    : null;
  const thinWhilePaused = Boolean(edition?.thin && (pausedJob || edition?.state === 'paused' || edition?.writingPaused));
  const isReady = !thinWhilePaused && (edition?.state === 'ready' || Boolean(edition?.paragraphs?.length));
  const hasAi = Boolean(state.server?.ai && state.server.ai.state !== 'none');
  if (!isReady && !hasAi && total === 0 && !firstRun) return '';

  if (state.firstBriefBarJustDismissed) {
    return '<div class="first-brief-bar is-dismissed" aria-hidden="true"></div>';
  }

  const pausedKind = pausedJob && pausedJob === mail ? 'mail' : 'feed';
  // On the Feed the line above the list says the pause; said twice it would be two statuses.
  const pausedLine = !isReady && pausedJob && state.section !== 'feed' ? listLine({ ...pausedJob, total: 0 }, pausedKind, { now }) : null;

  let copy;
  let acts = '';
  let barState = isReady ? 'ready' : 'preparing';
  if (isReady) {
    copy = `<span class="fb-copy"><b>Your first Brief is ready</b> · <button type="button" class="fb-open" data-action="open-first-brief">Open</button></span>`;
  } else if (edition?.state === 'writing' || firstRun?.state === 'writing') {
    copy = '<span class="fb-copy"><b>Preparing your first Brief</b> <span class="fb-detail">· writing now</span></span>';
  } else if (pausedLine) {
    barState = 'paused';
    const actBtn = (act) => act
      ? ` · <button type="button" class="fb-open" data-action="${act.target.startsWith('sort-') ? 'retry-sorting' : 'open-setting'}" data-id="${escapeHtml(act.target)}" data-kind="${pausedKind}">${escapeHtml(act.label)}</button>`
      : '';
    copy = `<span class="fb-copy"><b>${escapeHtml(pausedLine.title)}</b>${pausedLine.detail ? ` <span class="fb-detail">${escapeHtml(pausedLine.detail)}</span>` : ''}</span>`;
    const btns = `${actBtn(pausedLine.action)}${actBtn(pausedLine.secondaryAction)}`;
    if (btns) acts = `<span class="fb-acts">${btns}</span>`;
  } else if (writingPause) {
    barState = 'paused';
    const exhausted = Boolean(writingPause.usagePause?.exhausted);
    const detail = usagePauseDetail(writingPause, now);
    const actBtn = (act) => act
      ? ` · <button type="button" class="fb-open" data-action="${act.target.startsWith('sort-') ? 'retry-sorting' : 'open-setting'}" data-id="${escapeHtml(act.target)}" data-kind="brief">${escapeHtml(act.label)}</button>`
      : '';
    const primary = exhausted ? { label: 'Open AI settings', target: 'ai.use' } : { label: 'Write now', target: 'sort-retry' };
    const secondary = exhausted ? null : { label: 'Change the limit', target: 'ai.pause' };
    copy = `<span class="fb-copy"><b>Brief writing is paused.</b> <span class="fb-detail">${escapeHtml(detail)}</span></span>`;
    acts = `<span class="fb-acts">${actBtn(primary)}${actBtn(secondary)}</span>`;
  } else if (total > 0) {
    const remaining = Math.max(0, total - sorted);
    const elapsed = Math.max(1000, hasStart ? now - startedAt : 60_000);
    const mins = remaining === 0 ? 0
      : sorted >= 5 ? Math.max(1, Math.min(30, Math.round((remaining * (elapsed / sorted)) / 60_000)))
      : Math.max(1, Math.min(15, Math.ceil(remaining / 150)));
    const detail = remaining === 0 || pausedJob ? '' : `· about ${mins} ${mins === 1 ? 'minute' : 'minutes'}`;
    copy = `<span class="fb-copy"><b>Preparing your first Brief</b>${detail ? ` <span class="fb-detail">${escapeHtml(detail)}</span>` : ''}</span>`;
  } else {
    copy = '<span class="fb-copy"><b>Preparing your first Brief</b></span>';
  }
  const hint = !state.firstBriefShortcutsSeen && !pausedLine && !writingPause
    ? '<span class="fb-hint">Press <kbd>?</kbd> for keyboard shortcuts</span>'
    : '';
  return `<div class="first-brief-bar${isReady ? ' is-ready' : ''}" role="status" aria-live="polite" data-first-brief-bar="${barState}">
    <span class="fb-dot" aria-hidden="true">●</span>
    ${copy}
    ${acts}
    ${hint}
    <button type="button" class="fb-close" data-action="dismiss-first-brief-bar" aria-label="Dismiss" title="Dismiss">${iconSvg('close', 14)}</button>
  </div>`;
}

/**
 * What is about the whole page, above everything.
 * At most one top strip at a time. Priority in server mode:
 * sign-in needed > offline > account/AI alert > new version > back online.
 */
export function renderBanner(state, now = Date.now()) {
  if (state.isLiveMode && state.live?.status === 'disconnected') return '';
  const strip = (state.isLiveMode && state.ready ? renderLiveBanner(state) : '')
    || (state.isSnapshotMode ? renderSnapshotBanner(state) : '')
    || (state.snapshotError ? renderSnapshotError(state.snapshotError) : '')
    || (state.server?.problem ? renderServerProblem(state.server.problem, state.server.accessLost, state.server.openCommand) : '')
    || renderHealthBanners(state, now, { includeBackOnline: false, includeRecovery: false })
    || renderBuildReloadBanner(state)
    || (state.isServerMode && state.ready && (state.network?.backOnlineUntil || 0) > now ? renderBackOnlineStrip() : '');
  return strip && `<div class="page-banner">${strip}</div>`;
}
