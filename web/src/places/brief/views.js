import { renderTime } from '../../shared/itemTime.js';
import { FRESH_MS } from '../../shared/feed-decision.js';
import { isDueNow } from '../reminders/record.js';
import { renderAge } from '../../shared/series.js';
import { renderBriefReminder, renderNowEntry, renderTodayEvent, renderWaitingMailCard, renderWrittenEdition } from '../../design/brief.js';
import { editionKey, editionName } from './editionName.js';
import { canRefreshBrief, refreshHeld } from './refresh.js';
import { renderNeedMessage } from '../messages/views.js';
import { titleWithoutAddress, mailRequestDeadline, waitingMailDeadline, sourceQuestion } from '../../shared/importance.js';
import { deadlineWords } from '../../shared/deadlineWords.js';
import { creatorName } from '../../shared/showName.js';
import { collapseRepeatedRecords, replySubject } from '../mail/kinds.js';
import { quickReplies } from '../mail/replyBar.js';
import { renderDesignDayColumns, renderDesignMemo } from '../../design/layout.js';
import { feedActivity, writerPause } from '../../shared/modelActivity.js';
import { isForAgent } from '../mail/voice.js';
import { canPlayStoryExcerpt, isExcerptTime } from '../feed/excerpt-playback.js';
import { contextButtons } from '../ask/context.js';
import { renderBriefDeliveries } from '../tracking/views.js';
import { renderCompactTaskRow, todayAndOverdueTasks } from '../taskApps/views.js';
import { originMark } from '../../shared/origin.js';
import { renderWeatherNow } from '../../panel/dayWidgets.js';
import { currentHealth } from '../../frame/banners.js';
import { playableOf } from '../../player/playable.js';
import { rowDetail } from '../../player/views.js';
import { continueItem, progressLabel } from '../saved/inProgress.js';
import { hasPicture, renderReaderPicture, renderThumb } from '../../reader/pictures.js';
import { BUDGET_EXHAUSTED_NOTE, FALLBACK_NOTE, FALLBACK_TOOLTIP } from '../../shared/agentFirst.js';
import { escapeHtml } from '../../shared/html.js';
import { aiMark } from '../../shared/aiMark.js';
import { iconSvg, preparationWave, voiceWaveSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { formatResumeWhen, listLine, sortingJobsOf, stageOf, usagePauseDetail } from '../../shared/sortingStatus.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { densityOf } from '../../frame/view.js';
import { renderWishes } from '../../shared/moreLess/views.js';
import { plainWhy, renderAvatar, renderLock, renderWhy, whyOf } from '../../shared/parts.js';
import { firstRows, renderAlsoIn, renderMore, renderTray, rowClasses, timeOf } from '../../shared/row.js';
import { clock } from '../../shared/text.js';
import { describeChecks } from '../../state/sourceChecks.js';
import { renderNewAgents } from '../agents/views.js';
import { renderRuleProposal } from '../algorithm/ruleViews.js';
import { renderSuggestions } from '../algorithm/suggestions.js';
import { accountsOf, inboxConversation, isWithAgent, settledMail } from '../mail/list.js';
import { eventTime, senderName } from '../mail/views.js';
import { renderSenderMark } from '../mail/rows.js';
import { isFeedItem } from '../feed/edition.js';
import { renderDesignFeedRow } from '../feed/design-row.js';
import { addDays, civil, named } from '../calendar/days.js';
import { calendarCoversDay, describeNow, entriesOf, knowsFree, onDay } from '../calendar/entries.js';
import { headingOf } from './glance.js';
import { greetingHtml, seasonCountdown, seasonGreeting, seasonLine } from '../../shared/season.js';
import { actionNameFor, missedOf } from './missed.js';
import { briefOverview, feedGroupsOf, isAddedToday, isBriefSource, isBriefPin, pinnedItems } from './page.js';
import { memoOf, renderMemo } from './memo.js';
import { renderEditionThumbs } from './feedback.js';
import { PARTS } from './parts.js';
import { identityOf } from '../../shared/identity.js';
import { choicesOf } from './settings.js';
import { followedFolderCount, gettingStartedView, latestAgentTask, latestReminder } from './gettingStarted.js';
import { GETTING_STARTED_WORDS } from './gettingStartedWords.js';
import { BOARD, briefMenuButton, mediaOf, renderBoard } from './board.js';
import { keepSeen, newAbove, onePerSource } from './picks.js';
import { accountOf } from './social.js';
import { foldName } from '../feed/tiers.js';

export function renderBrief(state, designed = false, now = Date.now()) {
  const board = designed ? renderBoardBrief(state, now) : '';
  if (board) return `<main class="page"><div class="memo sc bd-memo" data-brief-board><div class="bd-in">${board}</div></div></main>`;
  const content = renderBriefContents(state, designed, now);
  return designed ? renderDesignMemo({ day: state.writtenEditionSlot === 'day' || !state.server?.brief?.edition?.paragraphs?.length,
    heading: '', content }) : content;
}

function renderBriefContents(state, designed, now = Date.now()) {
  const isWhole = !state.query?.trim() && state.statusFilter === 'active';
  const pins = pinnedItems(state);
  if (isWhole && state.pinsOpen) {
    return `<div class="brief brief-edition">
      <header class="greet"><h1>Pinned</h1><button type="button" class="btn" data-action="toggle-pins">Back to Brief</button></header>
      ${pins.length ? `<div class="day-rows">${pins.map((item) => renderBriefItem(state, item, false)).join('')}</div>`
        : '<p class="brief-empty">Pin an email, article, post, podcast or video to keep it here.</p>'}
    </div>`;
  }
  const health = currentHealth(state);
  const aiNotice = state.isServerMode ? noticeOfAi(state, health) : '';
  const checks = state.server.checks || [];
  const checkText = describeChecks(checks);
  const sourceAttention = Boolean(state.server.mail?.needAttention);
  const mailNotice = sourceAttention ? '<p class="notice-line" role="status"><span>Mail needs you to sign in again.</span><button type="button" class="fallback-link" data-action="nav" data-section="mail">Open Mail</button></p>' : '';
  // It waits for the person, so it stands on top and not under everything.
  const agentNotice = renderNewAgents(state);
  const hasIssues = state.server.problem || health.offline || health.accountAlerts.length
    || sourceAttention || state.server.refreshing || checks.some(({ state }) => state !== 'ok');
  const notices = renderSuggestions(state.server.layout, state.suggestionBusy, state.server.ai?.learningPause, state)
    + renderRuleProposal(state);
  if (isWhole && state.server?.brief?.edition) {
    return aiNotice + mailNotice + agentNotice + renderEdition(state, designed, now) + notices;
  }
  const nextPage = isWhole && state.page && state.nextPage ? renderNextPage(state) : '';
  const overview = isWhole ? renderOverview(state, designed) : renderPart(state, {
    id: 'results', title: 'Items', icon: 'search', tone: 'ink',
    items: (state.visibleItems || []).filter(isBriefSource),
  });
  const isPreparing = state.briefActivity || state.frontPage?.preparing || state.server.brief?.preparing;
  const waited = state.isServerMode && checks.length === 0 && !state.items.length;
  return `
    <div class="brief brief-edition">
      <div class="brief-masthead">
        <header class="greet">
          ${renderGreeting(state)}
          ${isWhole ? `<button type="button" class="btn" data-action="toggle-pins">${iconSvg('pin', 15)} Pinned${pins.length ? ` · ${pins.length}` : ''}</button>` : ''}
          ${isWhole ? briefMenuButton() : ''}
          <button type="button" class="icon-btn only-phone" data-action="nav" data-section="settings" aria-label="Settings">${iconSvg('gear', 19)}</button>
        </header>
        <button type="button" class="find-bar" data-action="open-find">${iconSvg('search', 17)}<span>${state.server?.ask ? 'Ask about your day, or find anything' : 'Find anything'}</span><kbd>${escapeHtml(shortcutLabelOf(state.shortcuts, 'find'))}</kbd><span class="brief-go" aria-hidden="true">${iconSvg('up', 17)}</span></button>
        ${aiNotice}
        ${mailNotice}
        ${agentNotice}
        ${hasIssues && checkText ? `<p class="brief-checks" role="status">${escapeHtml(checkText)}</p>` : ''}
        ${nextPage}
      </div>
      ${isWhole && !designed ? renderGettingStarted(state) : ''}
      ${overview || (!isPreparing && !hasIssues ? `<p class="brief-empty">${!isWhole ? 'No matching items' : waited ? 'Mail, Feed and Agenda items appear here as they arrive.' : 'No priorities to show'}</p>` : '')}
      ${notices}
      ${!hasIssues && checkText ? `<p class="brief-checks" id="checked">${escapeHtml(checkText)}</p>` : ''}
      ${isWhole && designed && overview ? renderGettingStarted(state, true) : ''}
    </div>
  `;
}

/** Way back to the last unfinished podcast or video from the past week when the player is dismissed. */
export function renderContinueLine(state) {
  if (state.isReadOnly) return '';
  const item = continueItem(state);
  if (!item) return '';
  const id = escapeHtml(item.id);
  const label = progressLabel(item);
  return `
    <div class="brief-continue" role="region" aria-label="Continue playing">
      <button type="button" class="brief-continue-open" data-action="resume-item" data-id="${id}">
        ${iconSvg(item.kind === 'video' ? 'video' : 'podcast', 15)}
        <span class="brief-continue-text">Continue <strong>“${escapeHtml(isFeedItem(item) ? titleWithoutAddress(item) : item.title)}”</strong></span>
        ${label ? `<span class="brief-continue-meta">${escapeHtml(label)}</span>` : ''}
      </button>
    </div>`;
}

/** One click gives another greeting for this part of the day. */
function renderGreeting(state) {
  const { server, isServerMode } = state;
  const { text, canChange: canCycle, hasDate } = headingOf(state);
  // The welcome to a first Brief stands.
  const season = isServerMode && !server.brief?.isFirstBrief ? seasonGreeting(state) : null;
  const canChange = canCycle && !season;
  const heading = season ? greetingHtml(season) : escapeHtml(text || 'Brief');
  const countdown = season ? '' : seasonCountdown(state);
  const activity = state.frontPage?.preparing || server.brief?.preparing || state.briefActivity
    ? (state.frontPage?.preparing || server.brief?.isFirstBrief ? 'Preparing your Brief…' : 'Refreshing your Brief…')
    : server.refreshing ? 'Checking sources…'
      : ['working', 'off'].includes(server.ai?.state) ? server.ai.message : '';
  return `<div><h1>${canChange ? `<button type="button" id="greeting" data-action="next-greeting" title="Another greeting">${heading}</button>` : heading}</h1>
    ${!hasDate && state.briefDateLabel ? `<p>${escapeHtml([state.briefDateLabel, countdown].filter(Boolean).join(' · '))}</p>` : countdown ? `<p>${escapeHtml(countdown)}</p>` : ''}
    ${activity ? `<p class="brief-status" role="status">${escapeHtml(activity)}</p>` : ''}
    ${isServerMode ? renderFallbackMeta(server.ai) : ''}</div>`;
}

/** Quiet plain dim meta line under the Brief date when sorted without the agent (not budget-used-up). */
export function renderFallbackMeta(ai) {
  const fb = ai?.fallback;
  if (!fb?.active || fb.budgetUsedUp) return '';
  return `<p class="fallback-meta" role="status" title="${escapeHtml(fb.tooltip || FALLBACK_TOOLTIP)}">${escapeHtml(fb.note || FALLBACK_NOTE)}</p>`;
}

export function renderMightHaveMissed(state) {
  const items = missedOf(state);
  if (!items.length) return '';
  return `
  <section class="missed" aria-labelledby="missed-title">
    <header class="missed-head">
      <h2 id="missed-title">${voiceWaveSvg(14)}<span>You might have missed</span></h2>
    </header>
    <div class="missed-list">
      ${items.map((entry) => renderMissedItem(state, entry)).join('')}
    </div>
  </section>`;
}

function renderMissedItem(state, entry, { isLead = false } = {}) {
  const titleTag = isLead ? 'h3' : 'p';
  const actions = (entry.actions || []).slice(0, 2);
  const buttons = actions.map((act, index) => {
    const actionName = actionNameFor(act);
    if (state.isReadOnly && actionName !== 'missed-open') return '';
    const cls = index === 0 ? 'btn is-first missed-primary' : 'btn missed-secondary';
    return `<button type="button" class="${cls}" data-action="${actionName}" data-id="${escapeHtml(entry.id)}" data-act-index="${index}">${escapeHtml(act.label)}</button>`;
  }).join('');
  const dismiss = state.isReadOnly
    ? ''
    : `<button type="button" class="missed-dismiss" data-action="missed-not-important" data-id="${escapeHtml(entry.id)}" aria-label="Not important: ${escapeHtml(entry.title)}">Not important</button>`;
  return `
    <article class="missed-item" data-missed-id="${escapeHtml(entry.id)}" data-missed-kind="${escapeHtml(entry.kind)}">
      <div class="missed-copy">
        <${titleTag} class="missed-title">${escapeHtml(entry.title)}</${titleTag}>
        ${entry.detail ? `<p class="missed-detail">${escapeHtml(entry.detail)}</p>` : ''}
      </div>
      <div class="missed-acts">
        ${buttons}
        ${dismiss}
      </div>
    </article>`;
}

/** Immediate-action labels for the Brief's catch-up group. Final wording owned by Comms. */
export const CATCH_UP_ACTION_LABELS = Object.freeze({
  open: 'Open',
  reply: 'Reply',
  ask: 'Ask agent',
});

/** Heading for the Brief's catch-up group. Final wording owned by Comms. */
const CATCH_UP_GROUP_TITLE = 'Worth catching up';

/** The person-facing label for a catch-up immediate action. */
export function catchUpActionLabel(action) {
  return Object.hasOwn(CATCH_UP_ACTION_LABELS, action) ? CATCH_UP_ACTION_LABELS[action] : String(action ?? '');
}

/**
 * The Brief item action path for a catch-up action. The production context
 * supplies the real helper; otherwise the ordinary Brief action route prefix
 * keeps the rendered form pointing somewhere. No route is created here.
 */
export function briefItemActionPath(ctx, itemId, action) {
  if (ctx && typeof ctx.briefItemActionPath === 'function') {
    return ctx.briefItemActionPath(itemId, action);
  }
  return `/api/brief/catch-up/${encodeURIComponent(String(itemId ?? ''))}/${encodeURIComponent(String(action ?? ''))}`;
}

/**
 * The "Worth catching up" group, already filtered and capped on the server.
 * Empty means hidden: no heading, no wrapper, no empty box.
 */
export function renderCatchUpGroup(group, ctx) {
  if (!group || group.id !== 'catch-up') return '';
  const items = Array.isArray(group.items) ? group.items : [];
  if (!items.length) return '';
  const heading = escapeHtml(typeof group.title === 'string' && group.title ? group.title : CATCH_UP_GROUP_TITLE);
  return `
    <section class="missed catch-up" aria-labelledby="catch-up-title">
      <header class="missed-head">
        <h2 id="catch-up-title"><span>${heading}</span></h2>
      </header>
      <div class="missed-list">
        ${items.map((item) => renderCatchUpItem(item, ctx)).join('')}
      </div>
    </section>`;
}

function renderCatchUpItem(item, ctx) {
  const id = escapeHtml(item?.id ?? '');
  const href = escapeHtml(item?.href ?? '');
  const title = escapeHtml(item?.title ?? '');
  const reason = escapeHtml(item?.reason ?? '');
  const action = item?.action;
  const label = escapeHtml(catchUpActionLabel(action));
  const originalDate = typeof item?.originalDate === 'string' ? item.originalDate : '';
  const at = Date.parse(originalDate);
  const dateHtml = renderTime(at) || (originalDate ? `<time datetime="${escapeHtml(originalDate)}">${escapeHtml(originalDate)}</time>` : '');
  const actionHtml = action === 'open'
    ? `<a class="btn missed-primary" href="${href}" data-catch-up-action="open">${label}</a>`
    : `<form method="post" action="${escapeHtml(briefItemActionPath(ctx, item?.id, action))}"><button type="submit" class="btn missed-primary" data-catch-up-action="${escapeHtml(action)}">${label}</button></form>`;
  return `
    <article class="missed-item catch-up-item" data-catch-up-item data-catch-up-id="${id}">
      <div class="missed-copy">
        <p class="missed-title"><a href="${href}">${title}</a></p>
        ${dateHtml || reason ? `<p class="missed-detail">${[dateHtml, reason].filter(Boolean).join(' · ')}</p>` : ''}
      </div>
      <div class="missed-acts">${actionHtml}</div>
    </article>`;
}

const TICKET_WALLET_WORDS = Object.freeze({
  section: 'Event tickets',
  qrCode: 'Show QR code',
  addToAppleWallet: 'Download Apple Wallet pass',
  saveToGoogleWallet: 'Save to Google Wallet',
});

/** 0-based ticket position within its source mail, matching the server's `ticketIndexOf`. */
function ticketIndexOf(item) {
  const match = /:ticket:(\d+)$/.exec(String(item?.id || ''));
  return match ? Math.max(0, Number(match[1]) - 1) : 0;
}

/** The person's same-day event tickets: a QR and pass one tap away, plus the sender's own save link. Empty stays hidden. */
export function renderTicketWallet(state) {
  const data = state.server?.brief?.ticketWallet;
  const items = Array.isArray(data?.items) ? data.items.filter((item) => item && item.isToday === true) : [];
  const cards = items.map(renderTicketWalletCard).filter(Boolean);
  if (!cards.length) return '';
  return `
    <section class="brief-part brief-ticket-wallet" aria-labelledby="part-tickets">
      ${partHead(state, { id: 'tickets', title: TICKET_WALLET_WORDS.section, icon: 'calendar', tone: 'today' })}
      <div class="day-rows">${cards.join('')}</div>
    </section>`;
}

function renderTicketWalletCard(item) {
  const event = item.event && typeof item.event === 'object' ? item.event : {};
  const wallet = item.wallet && typeof item.wallet === 'object' ? item.wallet : {};
  const sourceMailId = String(item.sourceMailId ?? '');
  const name = event.name || item.subject || TICKET_WALLET_WORDS.section;
  const time = typeof event.startsAt === 'string' && event.startsAt ? clock(new Date(event.startsAt)) : '';
  const details = [time, event.location, event.seat].filter((part) => typeof part === 'string' && part).join(' · ');
  const title = event.calendarEventId
    ? `<button type="button" class="open" data-action="select-item" data-id="${escapeHtml(event.calendarEventId)}"><span class="item-title">${escapeHtml(name)}</span></button>`
    : `<span class="item-title">${escapeHtml(name)}</span>`;
  const actions = [];
  if (wallet.applePass) {
    actions.push(`<button type="button" class="btn" data-action="brief-ticket-qr" data-source-mail-id="${escapeHtml(sourceMailId)}" data-ticket-index="${ticketIndexOf(item)}">${escapeHtml(TICKET_WALLET_WORDS.qrCode)}</button>`);
    actions.push(`<button type="button" class="btn" data-action="brief-ticket-pass" data-source-mail-id="${escapeHtml(sourceMailId)}" data-attachment-id="${escapeHtml(String(wallet.applePass.attachmentId ?? ''))}">${escapeHtml(TICKET_WALLET_WORDS.addToAppleWallet)}</button>`);
  }
  if (wallet.googleWallet && wallet.googleWallet.saveUrl) {
    actions.push(`<a class="btn" rel="noopener noreferrer" href="${escapeHtml(wallet.googleWallet.saveUrl)}">${escapeHtml(TICKET_WALLET_WORDS.saveToGoogleWallet)}</a>`);
  }
  return `
    <article class="item-card day-row brief-ticket" data-id="${escapeHtml(item.id)}">
      <span class="day-bar tone-today"></span>
      <span class="day-text">
        ${title}
        ${details ? `<span class="day-sub">${escapeHtml(details)}</span>` : ''}
        ${actions.length ? `<span class="brief-ticket-actions">${actions.join(' ')}</span>` : ''}
      </span>
    </article>`;
}

function renderOverview(state, designed = false) {
  const { attention: priorities, remindersInNeeds, events, pinned, rest, related, shown, eligibleMail, ...readingItems } = briefOverview(state, undefined, Date.now(), { designed });
  const showReminders = state.isServerMode && shown('reminders') && state.chosen?.modules?.some(mod => mod.id === 'reminders' && mod.on !== false);
  const scheduled = designed && showReminders
    ? new Set(state.reminders?.open?.map(one => `reminder:${one.id}`)) : null;
  const [first, ...queue] = scheduled ? priorities.filter(({ entry, line }) =>
    (entry || line).kind !== 'reminder' || !scheduled.has((entry || line).id)) : priorities;
  const renderPriority = ({ entry, line }, isLead = false) => entry
    ? renderMissedItem(state, entry, { isLead })
    : renderNeed(state, line, { isLead });
  const lead = !designed && first ? renderPriority(first, true) : '';
  const queueItems = queue.map((priority) => ({ ...priority, id: priority.line?.item || priority.id }));
  const { shown: queueRows, more } = queueItems.length
    ? firstRows(state, { items: queueItems, part: 'needs', isStrictCap: true }, 'brief:needs')
    : { shown: [], more: 0 };
  const followUps = !designed && queueRows.map((priority) => renderPriority(priority, queueRows.length === 1)).join('');
  const source = first?.entry?.kind || first?.line?.kind;
  const attention = lead && `<section class="brief-priorities" aria-labelledby="part-needs">
    <header class="brief-priority-head"><h2 id="part-needs">Needs you</h2><span>${source === 'mail' ? 'Mail' : 'Agenda'}</span>
      ${partMenu(state, 'needs', 'Needs you')}</header>
    <div class="brief-lead">${lead}${related ? `<div class="brief-related">
      <button type="button" class="link" data-action="select-item" data-id="${escapeHtml(related.item.id)}">${escapeHtml(related.item.title)}</button>
      <span>${escapeHtml(related.reason)}</span>
    </div>` : ''}</div>
    ${followUps ? `<div class="brief-follow-ups${queueRows.length === 1 ? ' brief-lead' : ''}">${followUps}</div>${renderMore('brief:needs', more)}` : ''}
  </section>`;

  const { feed, mail, catchUpItems } = readingItems;
  const { stories, later } = memoOf(state, feed);
  const calendar = designed ? '' : renderPart(state, { id: 'today', part: 'today', title: 'Up next', icon: 'calendar', tone: 'today', items: events, link: 'event' });
  const reminders = showReminders ? renderBriefReminders(state, remindersInNeeds, designed) : '';
  const tickets = shown('today') ? renderTicketWallet(state) : '';
  const weather = state.server.brief?.choices?.place && state.server.brief.weather?.hours?.length
    ? renderWeatherNow(state) : '';
  const deliveries = shown('deliveries') ? renderBriefDeliveries(state, (options) => partHead(state, options)) : '';
  const agenda = deliveries + calendar + reminders + tickets;
  const fromMail = mail.length ? renderPart(state, { id: 'reading-mail', title: 'From Mail', icon: 'mail', tone: 'mail', items: mail, link: 'mail' })
    + '<button type="button" class="link brief-mail-reading" data-action="open-mail-reading">Open Worth reading in Mail</button>' : '';
  const rail = designed ? '' : weather + (agenda ? `<div class="brief-agenda">${agenda}</div>` : '')
    + renderFeedPicks(state, later, stories.length ? 'For later' : 'From your feed') + fromMail;
  const kept = renderPart(state, { id: 'pinned', title: 'Pinned', icon: 'pin', tone: 'ink', dimIcon: true, items: pinned.filter(isBriefPin) })
    + renderPart(state, { id: 'added', title: 'Added for today', icon: 'addBrief', tone: 'ink', dimIcon: true, items: pinned.filter((item) => !isBriefPin(item)) });
  const paper = renderMemo(state, stories, later.length ? '' : partMenu(state, 'picks', 'From your feed'));
  const main = kept + paper;
  const reading = main || rail ? `<div class="brief-reading">${main ? `<div class="brief-main">${main}</div>` : ''}
    ${rail ? `<aside class="brief-rail" aria-label="Your day and later picks">${rail}</aside>` : ''}</div>` : '';
  const older = renderCatchUpGroup(catchUpItems.length && { ...state.server.brief.catchUp,
    items: catchUpItems.map((item) => state.briefItemActionPath ? item : { ...item, action: 'open' }) }, state);
  const restCount = rest.length;
  const restToggle = restCount
    ? `<button type="button" id="toggle-rest" class="btn" data-action="toggle-rest" aria-expanded="${Boolean(state.restOpen)}">${state.restOpen ? 'Hide other items' : `Show other items · ${restCount}`}</button>` : '';
  const waitingItems = designed && first ? [first, ...queueRows] : [];
  const waitingIds = new Set(waitingItems.map(priority => priority.entry?.itemIds?.[0] || priority.line?.item));
  waitingItems.push(...eligibleMail.filter(item => !waitingIds.has(item.id)).map(item => ({ line: { item: item.id } })));
  const eligibleIds = new Set(eligibleMail.map(item => item.id));
  const waitingMail = [];
  const mailDismissals = [];
  const otherAttention = [];
  for (const priority of waitingItems) {
    const id = priority.entry?.itemIds?.[0] || priority.line?.item;
    const item = state.items.find(candidate => candidate.id === id);
    const missedMail = priority.entry?.kind === 'mail';
    if (!missedMail && (priority.entry || item?.kind !== 'mail' || !eligibleIds.has(id))) {
      otherAttention.push(renderPriority(priority, priority === first));
      continue;
    }
    if (item?.kind !== 'mail') continue;
    const deadline = mailRequestDeadline(item);
    const question = item.mail?.sourceQuestion?.trim();
    waitingMail.push(renderWaitingMailCard({
      id,
      missedId: missedMail ? priority.entry.id : undefined,
      mark: renderSenderMark(item, true),
      sender: senderName(item),
      question: question?.endsWith('?') ? question : sourceQuestion(item.body) || replySubject(item),
      reply: quickReplies(state, item)[0],
      deadline: Number.isFinite(deadline?.at) && deadline.at > Date.now() ? deadlineWords(deadline.at) : '',
      actions: waitingActions(state, item),
      replyBox: waitingReplyBox(state, item),
    }));
    if (missedMail && !state.isReadOnly) {
      mailDismissals.push(`<button type="button" class="link" data-action="missed-not-important" data-id="${escapeHtml(priority.entry.id)}">Dismiss “${escapeHtml(replySubject(item))}”</button>`);
    }
  }
  const waiting = waitingMail.length || otherAttention.length ? `<section class="brief-waiting" aria-labelledby="part-needs"><h2 id="part-needs">Waiting for you</h2>
    ${waitingMail.length ? `<ul class="wy4 rv">${waitingMail.join('')}</ul>` : ''}
    ${otherAttention.length ? `<div class="retained-ui col">${otherAttention.join('')}</div>` : ''}
    ${mailDismissals.length ? `<details class="brief-waiting-options"><summary>Waiting mail options</summary>${mailDismissals.join('')}</details>` : ''}
    ${renderMore('brief:needs', more)}</section>` : '';
  const extraSchedule = weather + deliveries + tickets;
  const ongoing = designed && continueItem({ ...state, items: state.items.filter(item => ['podcast', 'video'].includes(item.kind) && !item.hiddenBy && !item.lowered) });
  const carryOn = ongoing
    ? `<section class="rv"><h2>Carry on</h2><ul class="rw4">${renderDesignFeedRow(state, ongoing, { listItem: true, continuing: true })}</ul></section>`
    : '';
  const schedule = designed ? (shown('today') ? renderDesignToday(state, events) : '') + reminders
    + (extraSchedule ? `<div class="retained-ui">${extraSchedule}</div>` : '') : '';
  // The design has one list of picks: the memo's top stories lead "Worth opening" instead of a second box.
  const leads = stories.map(group => feed.find(item => item.id === group[0]?.id)).filter(Boolean);
  const picks = [...new Map([...leads, ...later].map(item => [item.id, item])).values()].filter(item => item.id !== ongoing?.id);
  const opening = designed ? waiting + renderDesignPicks(state, picks)
    + carryOn + (kept || fromMail ? `<div class="retained-ui">${kept}${fromMail}</div>` : '') : '';
  const day = !designed ? attention + reading
    : renderDesignDayColumns({ schedule, priorities: opening });
  return day + older + (restToggle && !designed
    ? `<section class="brief-other" aria-label="Other items">${restToggle}${renderPart(state, { id: 'rest', title: 'Other items', icon: 'many', tone: 'ink', items: state.restOpen ? rest : [] })}</section>`
    : '');
}

/**
 * The quiet actions of a mail row on a "Waiting for you" card, shown on hover and focus (Test 7, B7): Reply opens a
 * short reply on the card, Later and Archive act in place. The card's title opens the mail.
 */
function waitingActions(state, item) {
  if (state.isReadOnly || item.mail?.box !== 'inbox') return '';
  const id = escapeHtml(item.id);
  const label = escapeHtml(senderName(item));
  const act = (action, icon, text, more = '') => `<button type="button" class="b" data-action="${action}" data-id="${id}" aria-label="${text}: ${label}"${more}>${iconSvg(icon, 15)}<span>${text}</span></button>`;
  return `<div class="wy-acts" role="group" aria-label="Actions for ${label}">${state.briefReplyId === item.id ? '' : act('brief-reply', 'reply', 'Reply')}${act('later', 'later', 'Later')}${act('done', 'archive', 'Archive')}</div>`;
}

/** The reply written on the card. Send sends it as Mail would, with Undo; Cancel keeps it as a draft. */
function waitingReplyBox(state, item) {
  if (state.briefReplyId !== item.id) return '';
  const draftId = state.mail?.details?.[item.id]?.answer;
  const one = draftId && state.mail.drafts?.[draftId];
  const id = escapeHtml(item.id);
  if (!one) return `<div class="wy-reply" role="status">Opening your reply…</div>`;
  return `<div class="wy-reply"><label class="sr-only" for="brief-reply-${id}">Reply to ${escapeHtml(senderName(item))}</label>
${withMic(`<textarea id="brief-reply-${id}" data-draft="${escapeHtml(draftId)}" rows="3" placeholder="Write to ${escapeHtml(senderName(item))}">${/^\n/.test(one.fields?.text || '') ? '\n' : ''}${escapeHtml(one.fields?.text || '')}</textarea>`, { ai: false })}
${one.problem ? `<p class="wy-problem" role="alert">${escapeHtml(one.problem)}</p>` : ''}
<div class="row"><button type="button" class="b primary" data-action="brief-reply-send" data-id="${id}" ${one.isAsked ? 'disabled' : ''}>${one.isAsked ? 'Sending…' : 'Send'}</button><button type="button" class="b" data-action="brief-reply-close" data-id="${id}">Cancel</button></div></div>`;
}

function briefEventTiming(item, today) {
  const { startsAt, endsAt, allDay, place } = item.extra || {};
  if (!Number.isFinite(startsAt)) return { time: '', detail: '' };
  const day = civil(startsAt).day;
  const time = day <= today ? (allDay ? 'All day' : clock(startsAt))
    : day === addDays(today, 1) ? 'Tomorrow'
    : named(day, day < addDays(today, 7) ? { weekday: 'long' } : { day: 'numeric', month: 'short' });
  const detail = [
    day > today && !allDay && clock(startsAt),
    !item.private && place?.split(',')[0],
    day <= today && !allDay && Number.isFinite(endsAt) && civil(endsAt).day === today && `until ${clock(endsAt)}`,
  ].filter(Boolean).join(', ');
  return { time, detail };
}

/** The colour of the calendar an event item came from, as Agenda shows it. */
function calendarToneOf(state, item) {
  const event = item.extra?.event || '';
  return (state.calendar?.calendars || []).find(({ id }) => event.startsWith(`${id} `))?.tone || '';
}

function renderDesignToday(state, events) {
  const { day, minute } = civil(Date.now());
  const calendarEvents = calendarCoversDay(state.calendar, day) && knowsFree(state)
    ? onDay(entriesOf(state), day).filter(entry => entry.kind === 'event') : null;
  const free = calendarEvents ? describeNow(calendarEvents, day, minute).split(' · ')[0] : '';
  if (!events.length && !free) return '';
  const key = 'brief:today';
  const { shown, more } = firstRows(state, { items: events, part: 'today' }, key);
  return `<section aria-labelledby="part-today"><h2 id="part-today"><button type="button" data-action="nav" data-section="event" aria-label="Open Agenda">Today</button></h2><ul class="tl4">
${free ? renderNowEntry({ time: 'Now', title: free, detail: '' }) : ''}
${shown.map(item => renderTodayEvent({
    selected: state.selectedId === item.id,
    tone: calendarToneOf(state, item),
    ...briefEventTiming(item, day),
    title: isFeedItem(item) ? titleWithoutAddress(item) : item.title,
    id: item.id,
  })).join('')}</ul>${renderMore(key, more)}</section>`;
}

function renderDesignPicks(state, items) {
  const picks = items.filter(isFeedItem);
  const key = 'brief:picks';
  const { shown, more } = firstRows(state, { items: picks, part: 'picks' }, key);
  return shown.length ? `<section aria-labelledby="part-picks"><h2 id="part-picks">Worth opening</h2><ul class="rw4 rv">
    ${shown.map(item => renderDesignFeedRow(state, item, { listItem: true })).join('')}
    </ul>${renderMore(key, more)}</section>` : '';
}

function partMenu(state, id, title) {
  return choicesOf(state) && PARTS[id] ? `<button type="button" class="icon-btn part-dots" id="part-menu-${id}" data-action="part-menu" data-id="${id}" aria-haspopup="menu" aria-label="Options for ${escapeHtml(title)}">${iconSvg('dots', 17)}</button>` : '';
}

const partHead = (state, { id, title, icon, tone, link = '', note = '', dimIcon = false, panelLink = null }) => {
  const place = link && state.places.find(({ sections }) => sections.includes(link));
  return `
      <header class="part-head tone-${tone}">
        ${dimIcon ? `<span class="part-icon-dim" aria-hidden="true">${iconSvg(icon, 16)}</span>` : `<span class="tile is-large">${iconSvg(icon, 18)}</span>`}<h2 id="part-${id}">${escapeHtml(title)}</h2>
        ${note ? `<span class="part-note">${escapeHtml(note)}</span>` : ''}
        ${place ? `<button type="button" class="link part-link" data-action="nav" data-section="${link}">${place.label}<span aria-hidden="true"> ›</span></button>` : ''}
        ${panelLink ? `<button type="button" class="link part-link" data-action="${escapeHtml(panelLink.action)}">${escapeHtml(panelLink.label)}<span aria-hidden="true"> ›</span></button>` : ''}
        ${partMenu(state, id, title)}
      </header>`;
};

/** Feed picks in the Brief: three groups (Read, Watch, Listen) by default, or one list. Empty groups are omitted. */
export function renderFeedPicks(state, items, title = 'From your feed') {
  const feedItems = items.filter(isFeedItem);
  if (!feedItems.length) return '';
  const totalMin = feedItems.reduce((sum, item) => sum + (item.durationSec ? Math.max(1, Math.round(item.durationSec / 60)) : item.body ? Math.max(1, Math.round(item.body.split(/\s+/).length / 220)) : 0), 0);
  const note = totalMin > 0 ? `About ${totalMin} min` : '';
  const grouping = choicesOf(state)?.feedGrouping || 'groups';
  if (grouping === 'list') {
    return renderPart(state, { id: 'picks', part: 'picks', title, icon: 'feed', tone: 'world', items: feedItems, link: 'feed', note });
  }
  const grouped = feedGroupsOf(feedItems);
  if (!grouped.length) return '';
  return `
    <section class="brief-part" aria-labelledby="part-picks">
      ${partHead(state, { id: 'picks', title, icon: 'feed', tone: 'world', link: 'feed', note })}
      <div class="brief-feed-groups">${grouped.map((group) => {
        const key = `brief:picks:${group.id}`;
        const { shown, more } = firstRows(state, { items: group.items, part: 'picks' }, key);
        return `
        <div class="brief-feed-group" data-group="${group.id}">
          <h3 class="brief-subhead">${iconSvg(group.icon, 14)}<span>${group.label}</span></h3>
          <div class="day-rows">${shown.map((item) => renderBriefItem(state, item, false)).join('')}</div>
          ${renderMore(key, more)}
        </div>`;
      }).join('')}</div>
    </section>`;
}

/** What needs the person stands as cards of its own. Everything else is one quiet list. */
function renderPart(state, { id, part, title, icon, tone, items, isCards = false, link = '', note = '', dimIcon = false }) {
  if (!items.length) return '';
  const key = `brief:${id}`;
  const { shown, more } = firstRows(state, { items, part }, key);
  return `
    <section class="brief-part" aria-labelledby="part-${id}">
      ${partHead(state, { id, title, icon, tone, link, note, dimIcon })}
      <div class="${isCards ? 'need-list' : 'day-rows'}">${shown.map((item) => renderBriefItem(state, item, isCards)).join('')}</div>
      ${renderMore(key, more)}
    </section>`;
}

const GS_TICK_SVG = '<svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.3 5 8.8 9.5 3.4"/></svg>';
const SHAPE_SAMPLE_ITEM = Object.freeze({ id: 'gs-shape-sample', kind: 'reading' });

function renderShapeExpand(state, step) {
  const wishes = renderWishes({ ...state, isReadOnly: false, felt: state.felt || {} }, SHAPE_SAMPLE_ITEM, true, { withMattered: false });
  return `
    <div class="gs-expand gs-shape-expand" data-key="gs-shape-expand">
      <div class="gs-shape-picture" aria-hidden="true" inert>
        <div class="gs-shape-head">
          <span class="gs-shape-title">${escapeHtml(GETTING_STARTED_WORDS.shapeItemTitle)}</span>
          <span class="gs-shape-meta">${escapeHtml(GETTING_STARTED_WORDS.shapeItemMeta)}</span>
        </div>
        ${wishes}
      </div>
      <p class="gs-step-hint gs-expand-note">${escapeHtml(step.hint)}</p>
    </div>`;
}

function renderJournalExpand(state) {
  const shareOn = Boolean(state.gettingStarted?.journalShare);
  return `
    <div class="gs-expand gs-journal-expand" data-key="gs-journal-expand">
      <div class="gs-journal-fact">
        <span class="gs-journal-label">${escapeHtml(GETTING_STARTED_WORDS.journalWhereLabel)}</span>
        <span class="gs-journal-value">${escapeHtml(GETTING_STARTED_WORDS.journalWhereValue)}</span>
      </div>
      <div class="gs-journal-share">
        <div class="gs-journal-share-row">
          <div class="gs-journal-share-copy">
            <span id="gs-journal-share-label" class="gs-journal-label">${escapeHtml(GETTING_STARTED_WORDS.journalShareLabel)}</span>
            <p class="suggestion-lock gs-journal-lock">${iconSvg('lock', 13)}<span class="suggestion-lock-tag">${escapeHtml(GETTING_STARTED_WORDS.journalSharePrivacy)}</span></p>
          </div>
          <button type="button" role="switch" class="switch" id="gs-journal-share" data-action="brief-journal-share" aria-checked="${shareOn ? 'true' : 'false'}" aria-labelledby="gs-journal-share-label"><i></i></button>
        </div>
        ${shareOn ? `<p class="gs-step-hint gs-journal-note">${escapeHtml(GETTING_STARTED_WORDS.journalShareNote)}</p>` : ''}
      </div>
      <div class="gs-journal-actions">
        <button type="button" class="gs-action gs-journal-start" id="brief-journal-start" data-action="brief-journal-start">${escapeHtml(GETTING_STARTED_WORDS.journalStartButton)}</button>
      </div>
    </div>`;
}

function renderStepResult(state, step) {
  if (step.id === 'task') {
    const task = latestAgentTask(state);
    if (!task) return `<p class="gs-step-hint gs-result"><b>${escapeHtml(GETTING_STARTED_WORDS.taskDoneLabel)}</b></p>`;
    const detail = task.due ? `${escapeHtml(task.title)} · ${escapeHtml(task.due)}` : escapeHtml(task.title);
    return `<p class="gs-step-hint gs-result"><b>${escapeHtml(GETTING_STARTED_WORDS.taskDoneLabel)}:</b> ${detail}</p>`;
  }
  if (step.id === 'reminder') {
    const reminder = latestReminder(state);
    if (!reminder) return `<p class="gs-step-hint gs-result"><b>${escapeHtml(GETTING_STARTED_WORDS.reminderDoneLabel)}</b></p>`;
    const detail = reminder.when ? `${escapeHtml(reminder.title)} · ${escapeHtml(reminder.when)}` : escapeHtml(reminder.title);
    return `<p class="gs-step-hint gs-result"><b>${escapeHtml(GETTING_STARTED_WORDS.reminderDoneLabel)}:</b> ${detail}</p>`;
  }
  if (step.id === 'projects') {
    const count = followedFolderCount(state);
    const label = GETTING_STARTED_WORDS.foldersDoneLabel(count);
    return `<p class="gs-step-hint gs-result"><b>${escapeHtml(label)}</b> · <button type="button" class="gs-result-btn" data-action="brief-setup-projects">${escapeHtml(GETTING_STARTED_WORDS.foldersChangeButton)}</button></p>`;
  }
  if (step.id === 'journal') {
    return `<p class="gs-step-hint gs-result">${escapeHtml(GETTING_STARTED_WORDS.journalDoneLine)}</p>`;
  }
  return '';
}

/** Quiet sunk checklist under the Brief header. Each step ticks from real state, never from clicks. */
export function renderGettingStarted(state, compact = false) {
  const view = gettingStartedView(state);
  if (!view) return '';
  const { steps, doneCount, total, allDone } = view;
  const counter = GETTING_STARTED_WORDS.counter(doneCount, total);
  const counterAria = GETTING_STARTED_WORDS.counterAria(doneCount, total);
  const shapeOpen = Boolean(state.gettingStarted?.shapeOpen);
  const journalOpen = Boolean(state.gettingStarted?.journalOpen);
  if (compact && allDone) return '';
  const dismiss = `<button type="button" class="ib" data-action="brief-hide-getting-started" aria-label="${escapeHtml(GETTING_STARTED_WORDS.hideAria)}">${iconSvg('close', 14)}</button>`;
  return `
    ${compact ? `<details class="rv" data-key="brief-setup"><summary class="fsl"><span>${escapeHtml(GETTING_STARTED_WORDS.title)} · ${escapeHtml(counter)}</span><span class="push">Finish</span>${dismiss}</summary>` : ''}
    <section class="brief-getting-started${allDone ? ' is-all-done' : ''}" aria-labelledby="part-getting-started">
      <header class="gs-head${compact ? ' sr-only' : ''}">
        <span class="gs-chip">${iconSvg('sparkle', 13)}<h2 id="part-getting-started" class="gs-title">${escapeHtml(GETTING_STARTED_WORDS.title)}</h2></span>
        ${total > 0 ? `<span class="gs-count" aria-label="${escapeHtml(counterAria)}">${escapeHtml(counter)}</span>` : ''}
        ${compact ? '' : `<button type="button" class="gs-hide" id="brief-hide-getting-started" data-action="brief-hide-getting-started" aria-label="${escapeHtml(GETTING_STARTED_WORDS.hideAria)}" title="${escapeHtml(GETTING_STARTED_WORDS.hideAria)}">${iconSvg('close', 14)}</button>`}
      </header>
      ${allDone ? '' : `<p class="gs-meta gs-agent-note"><span class="gs-wide-only">${escapeHtml(GETTING_STARTED_WORDS.headerWide)}</span><span class="gs-narrow-only">${escapeHtml(GETTING_STARTED_WORDS.headerNarrow)}</span></p>`}
      <ol class="gs-list">
        ${steps.map((step) => {
          const isShapeExpanded = !step.done && step.id === 'shape' && shapeOpen;
          const isJournalExpanded = !step.done && step.id === 'journal' && journalOpen;
          const isExpanded = isShapeExpanded || isJournalExpanded;
          const isExpandable = step.id === 'shape' || step.id === 'journal';
          const collapseAria = isShapeExpanded ? GETTING_STARTED_WORDS.shapeHideAria : GETTING_STARTED_WORDS.journalHideAria;
          const actionBtn = step.done
            ? ''
            : isExpanded
              ? `<button type="button" class="gs-hide gs-collapse" id="${escapeHtml(step.buttonId)}" data-action="${escapeHtml(step.action)}" aria-expanded="true" aria-label="${escapeHtml(collapseAria)}" title="${escapeHtml(collapseAria)}">${iconSvg('down', 14)}</button>`
              : `<button type="button" class="gs-action" id="${escapeHtml(step.buttonId)}" data-action="${escapeHtml(step.action)}"${isExpandable ? ' aria-expanded="false"' : ''}><span class="gs-action-label">${escapeHtml(step.button)}</span><span class="gs-action-chevron" aria-hidden="true">›</span></button>`;
          const hintOrResult = step.done
            ? renderStepResult(state, step)
            : isExpanded
              ? ''
              : `<p class="gs-step-hint">${escapeHtml(step.hint)}</p>`;
          return `
          <li class="gs-row${step.done ? ' is-done' : ''}${isExpanded ? ' is-expanded' : ''}" data-step="${escapeHtml(step.id)}" data-done="${step.done ? 'true' : 'false'}">
            <span class="gs-ring" aria-hidden="true">${step.done ? GS_TICK_SVG : ''}</span>
            <div class="gs-copy">
              <span class="gs-step-title">${escapeHtml(step.title)}${step.optional ? `<span class="gs-optional">${escapeHtml(GETTING_STARTED_WORDS.optionalTag)}</span>` : ''}</span>
              ${hintOrResult}
            </div>
            ${actionBtn}
            ${step.done ? '' : `<button type="button" class="gs-step-dismiss" data-action="brief-dismiss-getting-started-step" data-step="${escapeHtml(step.id)}" aria-label="${escapeHtml(GETTING_STARTED_WORDS.stepDismissAria(step.title))}" title="${escapeHtml(GETTING_STARTED_WORDS.stepDismissAria(step.title))}">${iconSvg('close', 12)}</button>`}
            ${isShapeExpanded ? renderShapeExpand(state, step) : ''}
            ${isJournalExpanded ? renderJournalExpand(state) : ''}
          </li>`;
        }).join('')}
      </ol>
      ${allDone ? `<p class="gs-closing" role="status">${escapeHtml(GETTING_STARTED_WORDS.closing)}</p>` : ''}
    </section>${compact ? '</details>' : ''}`;
}

/** Reminders chosen for the Brief: upcoming ones not already in Needs you. */
function renderBriefReminders(state, remindersInNeeds, designed = false) {
  const open = state.reminders?.open || [];
  const hiddenLists = new Set(state.reminders?.lists?.filter(list => list.isShown === false).map(list => list.name));
  // One whose time came today stands first.
  const upcoming = open.filter(one => !hiddenLists.has(one.list) && (designed || !remindersInNeeds.has(`reminder:${one.id}`)))
    .sort((a, b) => Number(isDueNow(b)) - Number(isDueNow(a)));
  const externalTasks = todayAndOverdueTasks(state);
  if (!upcoming.length && !externalTasks.length) return '';
  const key = 'brief:reminders';
  const isWhole = state.view?.whole?.includes(key);
  const shown = isWhole || upcoming.length <= 6 ? upcoming : upcoming.slice(0, 5);
  const shownTasks = isWhole ? externalTasks : externalTasks.slice(0, 3);
  const more = (upcoming.length - shown.length) + (externalTasks.length - shownTasks.length);
  if (designed) return `<section class="rv"><h2>Reminders</h2>${shown.map(({ id, title, due, list }) =>
    renderBriefReminder({ id, title, due, readOnly: state.isReadOnly, ring: identityOf(list || 'Reminders') })).join('')}${shownTasks.map((task) => renderCompactTaskRow(task, { readOnly: state.isReadOnly })).join('')}${renderMore(key, more)}</section>`;
  return `
    <section class="brief-part" aria-labelledby="part-reminders">
      ${partHead(state, { id: 'reminders', title: 'Reminders', icon: 'clock', tone: 'today', link: 'event' })}
      <ul class="day-rows work-list">${shown.map((one) => `
        <li class="work-row" data-key="rem-${escapeHtml(one.id)}">
          <button type="button" role="checkbox" ${state.isReadOnly ? 'disabled' : ''} class="work-tick is-todo" data-action="brief-done-reminder" data-id="${escapeHtml(one.id)}" aria-checked="false" aria-label="${escapeHtml(one.title)}"><i></i></button>
          <span class="work-text"><b>${escapeHtml(one.title)}</b>${one.due ? `<span class="day-sub">${escapeHtml(one.due)}</span>` : ''}</span>
        </li>`).join('')}</ul>
      ${shownTasks.map((task) => renderCompactTaskRow(task, { readOnly: state.isReadOnly })).join('')}
      ${renderMore(key, more)}
    </section>`;
}

const NEED_LOOK = { reminder: { icon: 'clock', tone: 'overdue' }, mail: { icon: 'mail', tone: 'mail' }, event: { icon: 'calendar', tone: 'today' } };
const NEED_OPEN = { mail: 'Open mail', event: 'Open event', reminder: 'Open reminders' };

function renderNeed(state, line, { isLead = false } = {}) {
  if (line.kind === 'question' || line.kind === 'alert') return renderNeedMessage(state, line);
  const item = line.item && state.items.find(({ id }) => id === line.item);
  const { icon, tone } = NEED_LOOK[line.kind];
  const summary = item && !item.private && !item.localLabel?.localOnly && (isLead || densityOf(state, 'brief') !== 'calm')
    ? item.mail?.summary?.text || item.mail?.line || (item.summaryBy && item.gist) : '';
  const timing = item?.kind === 'event' ? eventTime(item) : '';
  const detail = [timing, item?.private ? '' : line.detail].filter(Boolean).join(' · ');
  const act = item ? `data-action="select-item" data-id="${escapeHtml(line.item)}"` : `data-action="open-need" data-open="${escapeHtml(line.open || '')}"`;
  const title = `${escapeHtml(line.title)}${item ? renderLock(item) : ''}`;
  const text = `<span class="item-title">${title}</span>
    ${detail ? `<span class="day-sub">${escapeHtml(detail)}</span>` : ''}
    ${summary && summary !== line.title && !detail.includes(summary) ? `<span class="item-gist">${escapeHtml(summary)}</span>` : ''}`;
  const actions = !state.isReadOnly && line.actions || [];
  const buttons = actions.map(({ label, icon: sign }, at) => `<button type="button" class="btn" data-action="do-need" data-id="${escapeHtml(line.id)}" data-at="${at}">${sign ? iconSvg(sign, 15) : ''}${escapeHtml(label)}</button>`).join('');
  const canOpen = Boolean(item || line.open);
  return `
    <article class="${item ? rowClasses(state, item, 'item-card') : ''} need" ${item ? `id="item-${escapeHtml(item.id)}" data-id="${escapeHtml(item.id)}"` : ''} data-key="${escapeHtml(line.id)}">
      ${isLead ? `
        <div class="brief-lead-copy"><h3>${title}</h3>
          ${detail ? `<p class="day-sub">${escapeHtml(detail)}</p>` : ''}
          ${summary && summary !== line.title && !detail.includes(summary) ? `<p class="item-gist">${escapeHtml(summary)}</p>` : ''}
        </div>
        <div class="need-acts">${buttons}${canOpen ? `<button type="button" class="btn missed-primary open" ${act}>${NEED_OPEN[line.kind]}</button>` : ''}</div>`
        : `${canOpen ? `<button type="button" class="open" ${act}>` : '<div class="open">'}
          <span class="avatar medium tone-${tone}" aria-hidden="true">${iconSvg(icon, 17)}</span>
          <span class="day-text">${text}</span>${canOpen ? '</button>' : '</div>'}
          ${buttons ? `<div class="need-acts">${buttons}</div>` : ''}`}
      ${item ? renderTray(state, item, { isFeelOnly: !isLead }) : ''}
    </article>`;
}

/** One row or card. An event shows its time first, everything else who it is from. */
function renderBriefItem(state, item, isCard) {
  const id = escapeHtml(item.id);
  const isEvent = item.kind === 'event';
  const density = densityOf(state, 'brief');
  const isPinned = state.pinsOpen ? item.pinned : isBriefPin(item);
  const addedToday = !isPinned && isAddedToday(item);
  // Rows in Pinned and Today only show normal meta (sender · time), never learning explanations.
  const why = isPinned || addedToday || density === 'calm' ? '' : whyOf(state, item) || (item.pagePlace !== undefined ? plainWhy(item, state) : '');
  // A line of text is for a card, and for who wants to see more. Never for a mail that nobody opened yet.
  const priority = item.priority === 'lifted' || item.forYouPick || ['matters', 'needs', 'reading'].includes(item.pagePlace);
  const hasGist = item.gist && !item.private && !item.localLabel?.localOnly && ((priority && item.summaryBy && density !== 'calm') || (isCard ? item.summaryBy : density === 'more' && !isEvent && (item.summaryBy || !['mail', 'note'].includes(item.kind))));
  const isPublic = !['mail', 'event', 'note'].includes(item.kind);
  const length = isPublic ? ((item.kind === 'reading' && !item.body ? '' : rowDetail(item)) || (item.durationSec ? `${Math.max(1, Math.round(item.durationSec / 60))} min` : '')) : '';
  const sender = senderName(item) || (isPublic ? item.sourceLabel : '');
  const from = isEvent ? [escapeHtml(item.private ? '' : item.extra?.place || '')]
    : [sender && `<span class="item-author">${escapeHtml(sender)}</span>`, renderAge(item) || escapeHtml(timeOf(item)), escapeHtml(length)];
  const sub = [...from, isPublic ? '' : escapeHtml(why)].filter(Boolean).join(' · ');
  const canPlay = !state.isReadOnly && (item.kind === 'podcast' || item.kind === 'video') && Boolean(playableOf(item, state));
  const isPlaying = canPlay && state.podcast?.playingId === item.id;
  const briefBadge = isPinned
    ? `<span class="brief-pin-mark" title="Pinned">${iconSvg('pin', 12)}<span class="sr-only">Pinned</span></span>`
    : addedToday
      ? '<span class="brief-today-mark" data-brief-added="true" title="Leaves your Brief tomorrow.">Today only</span>'
      : '';
  return `
    <article class="${rowClasses(state, item, 'item-card')} ${isCard ? 'need' : 'day-row'}" id="item-${id}" data-id="${id}" data-key="${id}">
      <button type="button" class="open" data-action="select-item" data-id="${id}">
        ${isEvent ? `<span class="day-bar tone-today"></span><span class="day-when">${escapeHtml(hoursOf(item))}</span>` : originMark(state, item) || renderAvatar(state, item, 'medium')}
        <span class="day-text ${isEvent ? 'is-line' : ''}">
          <span class="item-title">${escapeHtml(isFeedItem(item) ? titleWithoutAddress(item) : item.title)}${briefBadge}${renderLock(item)}</span>
          ${sub ? `<span class="day-sub">${sub}</span>` : ''}
          ${hasGist ? `<span class="item-gist">${escapeHtml(item.gist)}</span>` : ''}
          ${why && isPublic ? renderWhy(why, item) : ''}
        </span>
        ${isPublic && density !== 'calm' ? renderThumb(item) : ''}
      </button>
      ${canPlay ? `<button type="button" class="icon-btn brief-play ${isPlaying ? 'is-playing' : ''}" data-action="pod-play" data-id="${id}" aria-label="${isPlaying ? 'Pause' : 'Play'} ${escapeHtml(isFeedItem(item) ? titleWithoutAddress(item) : item.title)}" title="${isPlaying ? 'Pause' : 'Play'}">${iconSvg(isPlaying ? 'pause' : 'play', 16)}</button>` : ''}
      ${renderAlsoIn(state, item)}
      ${renderTray(state, item)}
    </article>`;
}

/** Under "Today" the day is known, so only the hours count. Elsewhere, as under "Pinned", the day too. */
function hoursOf(item, now = new Date()) {
  const { startsAt, endsAt, allDay } = item.extra || {};
  if (!Number.isFinite(startsAt)) return '';
  const isToday = new Date(startsAt).toDateString() === now.toDateString();
  if (allDay) return isToday || startsAt < now ? 'All day' : eventTime(item);
  if (!isToday) return eventTime(item);
  return endsAt > startsAt ? `${clock(startsAt)}–${clock(endsAt)}` : clock(startsAt);
}

/** What "N new · Show" brought, first in Your day: the rest of the day view has no ranked list to put it in. */
function renderFresh(state) {
  const fresh = state.briefFresh;
  if (!fresh || fresh.pageId !== state.frontPage?.id) return '';
  const items = fresh.ids.map((id) => state.items.find((item) => item.id === id)).filter((item) => item?.status === 'active');
  return renderPart(state, { id: 'fresh', title: 'New', icon: 'sparkle', tone: 'ink', dimIcon: true, items });
}

/** What arrived waits here, so that the page does not move while someone reads. */
export function renderNextPage(state) {
  const { newCount, hasSorted, hasTopics } = state.nextPage;
  if (!newCount && !hasSorted && !hasTopics) return '';
  return `
    <button type="button" id="next-page" class="next-page" data-action="next-page">
      ${newCount ? `${newCount} new` : hasTopics ? 'Picked for your topics' : `Sorted by ${escapeHtml(state.server.ai?.label || 'your AI')}`} <span>Show</span>
    </button>
  `;
}

const BRIEF_AUTOMATIC_REQUESTS_OFF = 'Automatic requests are off. New items are placed by simple rules.';

/** Without an AI nothing is broken. Said until the person hides it: what this page shows then, and where their mail is. */
function renderWithoutAi(state) {
  if (state.briefWithoutAiHidden) return '';
  const accounts = accountsOf(state);
  const mail = !accounts.length ? '' : accounts.some(isWithAgent)
    ? ' Mail that asks you something is here, and the rest is under Mail.' : ' Your agent doesn’t read your mail, so you find it under Mail.';
  return `
    <p class="notice-line" role="status" data-key="without-ai">
      <span>You use Counterphase without an AI, so your Brief shows what is new without summaries.${mail}</span>
      <span class="notice-acts"><button type="button" class="fallback-link" data-action="open-ai">Open AI settings</button>
      <button type="button" class="fallback-link" data-action="hide-without-ai">Hide</button></span>
    </p>`;
}
const noticeOfAi = (state, health) => (state.server.ai?.state === 'none' && !state.server.ai.notice && !health?.aiAlert ? renderWithoutAi(state) : renderAiNotice(state.server.ai, health));

/** The daily allowance and AI problems can each need their own action. */
export function renderAiNotice(ai, health = null) {
  const budgetNote = ai?.agentSortingBudget === 0 ? BRIEF_AUTOMATIC_REQUESTS_OFF : BUDGET_EXHAUSTED_NOTE;
  const budget = ai?.fallback?.budgetUsedUp || ai?.state === 'limit'
    ? `<p class="notice-line is-quiet is-budget" role="status">
        <span>${budgetNote} Ask is counted separately.</span>
        <button type="button" class="fallback-link" data-action="open-ai-daily">Change limit</button>
      </p>`
    : '';
  if (health?.aiAlert || ai?.reason === 'usage_pause') return budget;
  if (!['attention', 'none', 'unsupported'].includes(ai?.state) && !ai?.notice) return budget;
  return `${budget}
    <p class="notice-line" role="status">
      <span>${escapeHtml(ai.notice || ai.message)}</span>
      <button type="button" class="fallback-link" data-action="open-ai">Open AI settings</button>
    </p>
  `;
}

export { editionName };
const editionLabels = { day: 'Your day', mail: 'Mail', trending: 'Trending', favourites: 'From your favourites', news: 'News & newsletters', media: 'Podcasts & YouTube', social: 'Social' };

const editionNames = ['Morning', 'Afternoon', 'Evening'];
const editionDate = at => new Date(at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
const editionTime = at => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const FAILURE_REASONS = {
  changed: 'Something it was written from changed while it was being written.',
  verification: 'The writer’s answer didn’t match your sources, so it wasn’t shown.',
  timeout: 'The writer took too long to answer.',
  allowance: 'Today’s AI limit is used up.',
  writer: 'The writer couldn’t be reached.',
};
/**
 * Writing paused by the usage limit the person set (Test 8.1, tester run 6): said quietly, with where to change it.
 * The limit is under Settings, Your AI. Exported for tests.
 */
export function writingPausedText(edition, now = Date.now()) {
  const pause = edition?.writingPaused;
  if (!pause?.message && !pause?.usagePause) return '';
  if (pause.usagePause) return `Brief writing is paused. ${usagePauseDetail(pause, now)}`;
  const when = formatResumeWhen(pause.until, now);
  const until = when ? ` It resumes ${when}.` : '';
  return `Brief writing is paused. ${pause.message.replace(' Background work is paused.', '')}${until} You can change the limit in Settings, Your AI.`;
}
const WRITING_PAUSED_CONTROL = '<button type="button" class="b t" data-action="open-setting" data-id="ai.pause">Change the limit</button>';

/**
 * Paragraphs taken away because a source went private (Test 8.1, tester run 7). Sharing it again brings nothing back by
 * itself: the next edition includes it. Exported for tests.
 */
export function editionWithdrawnText(edition) {
  if (!edition?.withdrawn) return '';
  const next = Number.isFinite(edition.nextAt)
    ? `the next edition, ${new Date(edition.nextAt).toDateString() === new Date().toDateString() ? 'at' : 'tomorrow at'} ${editionTime(edition.nextAt)}` : 'the next edition';
  if (edition.isSourceRemoved) {
    return edition.withdrawn === 'all'
      ? `This edition was removed because you removed the account or source it was about. Your next edition is ${next.replace(/^the next edition,? ?/, '') || 'on its way'}.`
      : 'Part of this edition was removed because you removed the account or source it was about.';
  }
  return edition.withdrawn === 'all'
    ? `Your Brief’s sources are now private, so this edition was removed. If you share them again, ${next} includes them.`
    : `Part of this edition was removed because its source is now private. Sharing it again doesn’t bring that back; ${next} includes it.`;
}

/**
 * Why an edition failed and what comes next, in plain words (Test 8.1, tester run 6): never "Couldn’t update" alone.
 * Exported for tests.
 */
export function editionFailureText(edition) {
  const why = FAILURE_REASONS[edition?.failure] || '';
  const next = Number.isFinite(edition?.nextAt)
    ? `The next edition comes ${new Date(edition.nextAt).toDateString() === new Date().toDateString() ? 'at' : 'tomorrow at'} ${editionTime(edition.nextAt)}.` : '';
  return [why, edition?.canRetry ? '' : next].filter(Boolean).join(' ');
}
const shortSentence = new Intl.Segmenter('en-GB', { granularity: 'sentence' });
const sourceName = item => creatorName(item).split('<')[0].trim() || item.sourceLabel || item.title;

export function citation(item, label = sourceName(item), designed = false, state = null) {
  const icon = item.mail ? 'mail' : item.kind === 'event' ? 'calendar' : item.kind;
  const tone = item.mail?.category === 'newsletter' ? 'newsletter'
    : { reading: 'article', mail: 'mail', podcast: 'podcast', social: 'post', video: 'video' }[item.kind];
  const look = designed ? `cite${tone ? ` c-${tone}` : ''}` : 'brief-citation';
  const attributes = `class="${look}" data-format="${escapeHtml(item.kind)}" data-action="select-item" data-id="${escapeHtml(item.id)}" title="${escapeHtml(isFeedItem(item) ? titleWithoutAddress(item) : item.title)}"`;
  // In the designed Brief a citation is a link inside the sentence, as in the design: a button cannot wrap, so a long
  // title stood on a line of its own with the full stop below it. The click opens the item; the address is never followed.
  // With the page's state the designed citation carries the source's own picture or initials, as in the design.
  const mark = designed && state && item.kind !== 'event' ? renderAvatar(state, item, 'cite-face') : iconSvg(icon, 14);
  if (designed) return `<a href="#${escapeHtml(item.id)}" ${attributes}>${mark} ${escapeHtml(label)}</a>`;
  return `<button type="button" ${attributes}>${iconSvg(icon, 14)} ${escapeHtml(label)}</button>`;
}

/** "Your day" as a strip of the day in calendar colours, 07:00 to 22:00, with a mark for now and a key of calendars. */
function renderDayStrip(state) {
  if (!state.calendar || !calendarCoversDay(state.calendar, civil(Date.now()).day)) return '';
  const { day, minute } = civil(Date.now());
  const first = 7 * 60, last = 22 * 60, span = last - first;
  const at = value => Math.min(100, Math.max(0, ((value - first) / span) * 100));
  const events = onDay(entriesOf(state), day).filter(entry => entry.kind === 'event' && entry.from !== null)
    .map(entry => ({ ...entry, from: entry.day < day ? 0 : entry.from, to: entry.lastDay > day ? 1440 : entry.to }))
    .filter(entry => entry.to > first && entry.from < last);
  if (!events.length) return '';
  const names = new Map((state.calendar.calendars || []).map(({ id, name, tone }) => [tone, name]));
  const tones = [...new Set(events.map(entry => entry.tone))];
  const clock = value => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
  return `<div class="day-strip" role="img" aria-label="${escapeHtml(`Today: ${events.map(entry => `${entry.title} ${clock(entry.from)} to ${clock(Math.min(entry.to, 24 * 60 - 1))}`).join(', ')}`)}">
<div class="day-track">${events.map(entry => `<i class="tone-${escapeHtml(entry.tone)}" style="left: ${at(entry.from).toFixed(1)}%; width: ${Math.max(1.5, at(entry.to) - at(entry.from)).toFixed(1)}%;"></i>`).join('')}${minute >= first && minute <= last ? `<em style="left: ${at(minute).toFixed(1)}%;"></em>` : ''}</div>
<div class="day-hours" aria-hidden="true">${[7, 10, 13, 16, 19, 22].map(hour => `<span style="left: ${at(hour * 60).toFixed(1)}%;">${String(hour).padStart(2, '0')}</span>`).join('')}</div>
<div class="day-key" aria-hidden="true">${tones.map(tone => `<span class="tone-${escapeHtml(tone)}"><i class="calbar"></i>${escapeHtml(names.get(tone) || 'Calendar')}</span>`).join('')}<span class="day-now">Now ${clock(minute)}</span></div></div>`;
}

/** The cited episodes and videos as small tiles you can open, at most three, as in the design. */
function renderMediaTiles(row, sources) {
  const media = row.ids.map(id => sources.get(id)).filter(item => item && ['podcast', 'video'].includes(item.kind)).slice(0, 3);
  if (!media.length) return '';
  return `<div class="mtiles">${media.map(item => {
    const video = item.kind === 'video';
    const id = escapeHtml(item.id);
    const minutes = Number.isFinite(item.durationSec) && item.durationSec > 0 ? Math.max(1, Math.round((item.durationSec - (item.positionSec || 0)) / 60)) : 0;
    return `<button type="button" class="mt" data-action="select-item" data-id="${id}"><span class="${video ? 'lwv' : 'lwc'}" data-picture="${id}" data-size="small" data-key="mt-${id}" data-kept aria-hidden="true">${iconSvg(video ? 'play' : 'podcast', 20)}</span>
<span class="mt-copy"><b>${escapeHtml(isFeedItem(item) ? titleWithoutAddress(item) : item.title)}</b><small>${escapeHtml(item.sourceLabel || sourceName(item))}</small><span class="pill p-${video ? 'video' : 'podcast'}">${video ? 'Watch' : 'Listen'}${minutes ? ` · ${minutes} min` : ''}</span></span></button>`;
  }).join('')}</div>`;
}

/** Words that say what a sentence or an item is about: five letters or more, not the common ones. */
const COMMON_WORDS = new Set('about after again against because before being between could every first from have their there these thing those three through under where which while would years people today other still since month'.split(' '));
const aboutWords = (text) => new Set((String(text || '').toLowerCase().match(/\p{L}{5,}/gu) || []).filter((word) => !COMMON_WORDS.has(word)));
const shared = (a, b) => [...a].filter((word) => b.has(word)).length;

/**
 * The paragraph with its citations. A source named in a sentence is a link there. A source that is cited but not named
 * goes after the sentence that is about it, in brackets, so that it cannot be read as the start of the next sentence; a
 * citation that no sentence is about is not printed (Test 6). One text for each story: the writer puts a line break
 * between stories that have nothing to do with each other.
 */
export function editionTexts(row, sources, shortRead, designed = false, state = null) {
  const text = shortRead ? shortSentence.segment(row.text).containing(0)?.segment.trim() || row.text : row.text;
  const inline = new Map();
  for (const id of row.ids) {
    const item = sources.get(id);
    for (const name of [sourceName(item), item.title]) if (name?.length >= 3 && text.includes(name) && !inline.has(name)) inline.set(name, item);
  }
  const tokens = [...inline.keys()].sort((a, b) => b.length - a.length).map(name => RegExp.escape(name));
  const pattern = new RegExp(`(${[...tokens, String.raw`\b\d{1,2}:\d{2}\b`].join('|')})`, 'g');
  const referenced = new Set();
  const sentences = [...shortSentence.segment(text)].map(({ segment }) => segment);
  const rendered = sentences.map((sentence) => sentence.split(pattern).map(word => {
    const item = inline.get(word);
    if (item) {
      referenced.add(item.id);
      return citation(item, word, designed, state);
    }
    return /^\d{1,2}:\d{2}$/.test(word) ? `<strong>${escapeHtml(word)}</strong>` : escapeHtml(word);
  }).join(''));
  const after = sentences.map(() => []);
  const sentenceWords = sentences.map(aboutWords);
  for (const id of row.ids) {
    const item = sources.get(id);
    if (!item || referenced.has(id)) continue;
    const itemWords = aboutWords([item.title, item.gist, item.excerpt, item.mail?.line].filter(Boolean).join(' '));
    const scores = sentenceWords.map((words) => shared(words, itemWords));
    const best = Math.max(0, ...scores);
    // Inside these brackets a trailing handle goes, so no bracket stands inside a bracket: "(Mila Frost)".
    if (best >= 2) after[scores.indexOf(best)].push(citation(item, sourceName(item).replace(/(?<=\S)\s+\(@[^\s()]+\)$/, ''), designed, state));
  }
  const texts = [''];
  rendered.forEach((html, index) => {
    const space = html.match(/\s*$/)[0];
    texts[texts.length - 1] += after[index].length ? `${html.trimEnd()} (${after[index].join(' · ')})${space}` : html;
    if (space.includes('\n')) texts.push('');
  });
  return texts.map(one => one.trim()).filter(Boolean);
}
export const editionText = (...about) => editionTexts(...about).join(' ');

/**
 * An item the person archived, dismissed or moved away leaves the written Brief at once, without a new edition: its
 * citation, card and action, and the sentence about it unless another source shares that sentence. A paragraph left
 * without sources goes (Test 7, B6). An item made private still withdraws its whole paragraph.
 */
function withoutHandled(state, row, sources) {
  const byId = new Map(state.items.map(item => [item.id, item]));
  const isHandled = id => {
    const item = byId.get(id);
    return !item || item.status === 'done' || (item.kind === 'mail' && Boolean(item.mail?.box) && item.mail.box !== 'inbox');
  };
  const handled = row.ids.filter(isHandled);
  if (!handled.length) return row;
  const ids = row.ids.filter(id => !isHandled(id));
  if (!ids.length) return null;
  const sentenceOf = id => {
    if (row.about?.[id]) return row.about[id];
    const item = sources.get(id);
    if (!item) return '';
    const own = aboutWords([item.title, item.gist, item.excerpt, item.mail?.line].filter(Boolean).join(' '));
    const scored = [...shortSentence.segment(row.text)].map(({ segment }) => [segment.trim(), shared(aboutWords(segment), own)]);
    const best = scored.reduce((top, one) => (one[1] > top[1] ? one : top), ['', 1]);
    return best[0];
  };
  const kept = new Set(ids.map(id => row.about?.[id]).filter(Boolean));
  const dropped = new Set(handled.map(sentenceOf).filter(sentence => sentence && !kept.has(sentence)));
  const text = [...shortSentence.segment(row.text)].map(({ segment }) => segment)
    .map(segment => (!dropped.has(segment.trim()) ? segment : segment.includes('\n') ? '\n' : '')).join('').trim();
  if (!text) return null;
  return { ...row, text, ids, ...(row.suggestion && handled.includes(row.suggestion.id) ? { suggestion: null } : {}) };
}

function editionActions(state, row, sources, isCurrent, designed = false) {
  if (!isCurrent || row.section === 'day' || !row.suggestion || !row.ids.includes(row.suggestion.id)) return '';
  const item = sources.get(row.suggestion.id);
  const actionLook = designed ? 'act' : 'btn';
  if (row.suggestion.action === 'reply') {
    if (state.isReadOnly || item.mail?.box !== 'inbox' || item.mail.isAnswered
        || !item.mail.replies?.[0]?.text || !isForAgent(state, item)) return '';
    const label = `${iconSvg('reply', 14)} Draft a reply`;
    const target = `<span>to ${escapeHtml(sourceName(item))}</span>`;
    const button = `<button type="button" class="${actionLook}" data-action="brief-edition-reply"
      data-id="${escapeHtml(item.id)}">${label}${designed ? target : ''}</button>`;
    return designed ? button : `<div class="edition-action">${button}${target}</div>`;
  }
  if (row.suggestion.action === 'later' && canPlayStoryExcerpt(item, state)) {
    const time = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
    const passage = item.storyEvidence.passages?.find(({ timeSec }) =>
      isExcerptTime(timeSec) && row.text.split(/[^\d:]+/).includes(time(timeSec)));
    if (passage) {
      const target = `<span>${escapeHtml(passage.speaker || sourceName(item))}</span>`;
      const button = `<button type="button" class="${actionLook}" data-action="story-play-excerpt"
        data-id="${escapeHtml(item.id)}" data-sec="${passage.timeSec}">${iconSvg('play', 14)} Listen at ${time(passage.timeSec)}${designed ? target : ''}</button>`;
      return designed ? button : `<div class="edition-action">${button}${target}</div>`;
    }
  }
  // The post itself, or the topic as Trending opens it, while there still is one.
  const topic = row.suggestion.action === 'topic' && state.feed?.trending?.find(({ ids }) => ids.includes(item.id));
  const opens = topic ? ['brief-topic-open', topic.key, 'trend', 'See the topic'] : row.suggestion.action === 'open' ? ['select-item', item.id, 'social', 'Open the post'] : null;
  if (opens) {
    const button = `<button type="button" class="${actionLook}" data-action="${opens[0]}" data-id="${escapeHtml(opens[1])}">${iconSvg(opens[2], 14)} ${opens[3]}</button>`;
    return designed ? button : `<div class="edition-action">${button}</div>`;
  }
  const buttons = contextButtons(state, item, row.suggestion.action, 1, designed ? actionLook : '', row.ids);
  if (designed) return buttons;
  return buttons ? `<div class="edition-action">${buttons}<span>${escapeHtml(sourceName(item))}</span></div>` : '';
}

function pausedSortingInBrief(state, now = Date.now()) {
  const { feed, mail } = sortingJobsOf(state.server);
  const sorting = [feed, mail].filter(Boolean);
  if (sorting.some((job) => ['working', 'waiting'].includes(stageOf(job, now)))) return null;
  const paused = sorting.find((job) => stageOf(job, now) === 'paused');
  if (!paused) return null;
  const kind = paused === mail ? 'mail' : 'feed';
  const line = listLine(paused, kind, { now });
  return line ? { job: paused, kind, line } : null;
}

function renderPausedButtons(paused, buttonClass = 'btn') {
  if (!paused?.line) return '';
  const mk = (act) => act
    ? `<button type="button" class="${buttonClass}" data-action="${act.target.startsWith('sort-') ? 'retry-sorting' : 'open-setting'}" data-id="${escapeHtml(act.target)}" data-kind="${paused.kind}">${escapeHtml(act.label)}</button>`
    : '';
  return `${mk(paused.line.action)}${mk(paused.line.secondaryAction)}`;
}

/**
 * The first Brief, while it waits for the newest 48 hours to be sorted (or four minutes), then while it is written.
 * Real counts from `brief.edition.firstRun` (docs/SORTING-STATUS.md); words of C6.
 */
function renderFirstRun(state, firstRun, now = Date.now()) {
  const paused = firstRun.state === 'writing' ? null : pausedSortingInBrief(state, now);
  const counted = Number.isFinite(firstRun.total) && firstRun.total > 0
    ? ` ${firstRun.sorted.toLocaleString('en-GB')} of ${firstRun.total.toLocaleString('en-GB')} items from the last 48 hours sorted.` : '';
  const line = firstRun.state === 'writing' ? 'Your agent is writing it now.'
    : paused ? [paused.line.title, paused.line.detail].filter(Boolean).join(' ')
      : `It is written once the newest items are sorted.${counted}`;
  // Only Mail if Feed has nothing to sort, and the reverse.
  const hasFeed = !firstRun.feed || !firstRun.mail || firstRun.feed.total > 0;
  const hasMail = !firstRun.feed || !firstRun.mail || firstRun.mail.total > 0;
  return `<div class="brief brief-edition written-edition first-run-brief">
    <div class="edition-preparing">
      <div class="edition-status" role="status" data-first-run="${escapeHtml(firstRun.state)}">${preparationWave}
        <h1>Your first Brief</h1><p>${escapeHtml(line)}</p>
        ${paused ? renderPausedButtons(paused, 'btn') : ''}
      </div>
      <div class="edition-open">${hasFeed ? '<button type="button" class="btn" data-action="nav" data-section="feed">Open Feed</button>' : ''}${hasMail ? '<button type="button" class="btn" data-action="nav" data-section="mail">Open Mail</button>' : ''}</div>
    </div>
  </div>`;
}

function renderEdition(state, designed = false, now = Date.now()) {
  const { edition } = state.server.brief;
  const versions = [edition, ...(edition.history || [])];
  const selected = versions.find(record => record.slot && record.slot === state.writtenEditionSlot && edition.slots?.includes(record.slot)) || edition;
  const sources = new Map(state.items.filter(item => !item.private && !item.hiddenBy && !item.lowered && !item.localLabel?.localOnly && !item.extra?.warning).map(item => [item.id, item]));
  const rows = (selected.paragraphs || []).map(row => withoutHandled(state, row, sources)).filter(row => row?.ids.length && row.ids.every(id => sources.has(id)));
  const cited = new Set(rows.flatMap(row => row.ids));
  const listeningSeconds = [...cited].reduce((total, id) => {
    const item = sources.get(id);
    if (item.kind !== 'podcast' || !Number.isFinite(item.durationSec) || !playableOf(item, state)) return total;
    return total + Math.max(0, item.durationSec - (item.positionSec || 0));
  }, 0);
  const writing = edition.state === 'writing' || edition.state === 'waiting';
  const stamp = edition.at ? editionTime(edition.at) : '';
  const date = editionDate(edition.slots?.[0] || selected.slot || selected.at || Date.now());
  const selectedName = editionNames[(edition.slots || []).findIndex(slot => slot === selected.slot)] || 'Previous';
  const ai = state.server.ai;
  const pause = ['paused', 'unavailable'].includes(edition.state) && writerPause(ai?.roles);
  const activity = feedActivity(ai);
  const message = edition.problem || (edition.state === 'off' ? 'Turn on background Intelligence to prepare your Brief.'
    : edition.state === 'deferred' ? 'The latest edition couldn’t be verified. We’ll try again at the next edition.'
    : edition.state === 'toolPaused' ? 'Intelligence is paused. Open AI settings to resume it.'
    : edition.state === 'paused' && edition.failure === 'allowance' ? 'No automatic requests are available for this edition. Check your daily limit in Settings.'
    : edition.state === 'paused' ? pause || 'Brief writing is paused. Check the writer in AI settings.'
    : edition.state === 'unavailable' ? pause || (edition.failure === 'allowance' ? 'No automatic requests are available for this edition. Check your daily limit in Settings.' : 'The writer couldn’t prepare the latest edition.')
    : edition.state === 'recovered' ? 'Intelligence is available again. You can write the missed edition.'
    : edition.state === 'empty' ? 'Waiting for shared sources with enough detail to write about.'
    : writing ? (stamp && edition.paragraphs?.length ? `Preparing the next edition. The ${stamp} edition is still available.` : 'Reading shared mail, calendar events and Feed to prepare your Brief.')
    : editionWithdrawnText(edition) || (!rows.length ? 'No sources are available for this edition.' : writingPausedText(edition)));
  const pausedControl = message && !edition.problem && !edition.withdrawn && edition.writingPaused && !writing && rows.length ? WRITING_PAUSED_CONTROL : '';
  const replyCount = state.items.filter(item => item.mail?.box === 'inbox' && item.mail.group === 'reply' && !item.mail.isAnswered).length;
  const eventCount = calendarCoversDay(state.calendar, civil(Date.now()).day) && state.calendar.events.filter(event => event.start < new Date().setHours(24, 0, 0, 0) && event.end > Date.now()).length;
  const reminders = state.reminders?.open?.length || 0;
  const editionTabs = (edition.slots || []).map(slot => `<button type="button" data-action="brief-edition-slot" data-slot="${slot}" aria-pressed="${selected.slot === slot}" ${versions.some(record => record.slot === slot) ? '' : 'disabled'}>${editionTime(slot)}</button>`).join('');
  const showDay = designed && (!rows.length || state.writtenEditionSlot === 'day');
  const availableSlot = slot => versions.some(record => record.slot === slot && record.paragraphs?.some(row => row.ids.length && row.ids.every(id => sources.has(id))));
  const designTabs = designed ? `<div class="seg push" role="group" aria-label="Edition">
    <button type="button" data-action="brief-edition-slot" data-slot="day" class="${showDay ? 'on' : ''}" aria-pressed="${showDay}">Your day</button>
    ${(edition.slots || []).map(slot => {
      const active = !showDay && selected.slot === slot;
      return `<button type="button" data-action="brief-edition-slot" data-slot="${slot}" class="${active ? 'on' : ''}" aria-pressed="${active}" ${availableSlot(slot) ? '' : 'disabled'}>${editionTime(slot)}</button>`;
    }).join('')}</div>` : '';
  const tried = Number.isFinite(edition.attemptedAt) ? ` Tried at ${editionTime(edition.attemptedAt)}.` : '';
  const openPlaces = `<div class="edition-open"><button type="button" class="btn" data-action="nav" data-section="feed">Open Feed</button><button type="button" class="btn" data-action="nav" data-section="mail">Open Mail</button></div>`;
  if (edition.firstRun && !rows.length) return renderFirstRun(state, edition.firstRun, now);
  if (showDay) {
    const failed = ['unavailable', 'deferred'].includes(edition.state);
    const overview = renderOverview(state, true);
    const retry = !writing && (edition.canRetry || edition.state === 'recovered');
    return `<div class="brief brief-edition">
      <header class="mh"><div class="row wrap"><h1 class="h1" tabindex="-1">${escapeHtml(date)}</h1>${designTabs}${briefMenuButton('ib')}</div>${seasonLine(state, now)}
      ${message ? `<div class="st4" role="status"><span>${failed ? (edition.withdrawn === 'all' ? escapeHtml(editionWithdrawnText(edition)) : `<b>Couldn’t update your Brief.</b> ${escapeHtml(editionFailureText(edition))}${tried} Everything below is current.`) : escapeHtml(writing ? 'Writing your Brief. You can keep reading.' : (edition.problem || message))}</span>
        ${retry ? '<button class="b" data-action="brief-edition-retry">Try again</button>'
          : failed ? '<button class="b" data-action="open-menu" data-menu="design-activity" aria-haspopup="dialog">Details</button>' : pausedControl}</div>` : ''}</header>
      ${writing ? openPlaces : ''}
      ${state.page && state.nextPage ? renderNextPage(state) : ''}
      ${renderFresh(state)}
      ${overview}
      ${overview ? renderGettingStarted(state, true) : ''}
    </div>`;
  }
  const pictured = state.briefShortRead ? null : rows.find(row => row.section === 'news' && row.ids.some(id => sources.get(id).kind === 'reading' && hasPicture(sources.get(id))));
  const picture = pictured?.ids.map(id => sources.get(id)).find(item => item.kind === 'reading' && hasPicture(item));
  if (writing && !rows.length) return `<div class="brief brief-edition written-edition">
    <div class="edition-preparing">
      <div class="edition-status" role="status">${preparationWave}
        <h1>Your first Brief is being written</h1><p>${escapeHtml(message)}</p>
        ${activity ? '<p>' + escapeHtml(activity) + '</p>' : ''}
      </div>
      ${openPlaces}
      ${renderEditionPriorities(state)}
    </div>
  </div>`;
  if (designed && rows.length) {
    const failed = ['unavailable', 'deferred'].includes(edition.state);
    const failureControl = edition.canRetry
      ? '<button class="b" data-action="brief-edition-retry">Try again</button>'
      : failed
        ? '<button class="b" data-action="open-menu" data-menu="design-activity" aria-haspopup="dialog">Details</button>'
        : edition.state === 'recovered' ? '<button class="b" data-action="brief-edition-retry">Write missed edition</button>' : pausedControl;
    const status = message ? `<div class="st4" role="status"><span>${failed ? (edition.withdrawn === 'all' ? escapeHtml(editionWithdrawnText(edition)) : `<b>Couldn’t update your Brief.</b> ${escapeHtml(editionFailureText(edition))}${tried}`) : escapeHtml(edition.problem || message)}</span>${failureControl}</div>` : '';
    const facts = [
      renderWeatherNow(state),
      eventCount ? `<button data-action="nav" data-section="event">${iconSvg('calendar', 17)} ${eventCount} ${eventCount === 1 ? 'event' : 'events'} today</button>` : '',
      reminders ? `<button data-action="nav" data-section="event">${iconSvg('check', 17)} ${reminders} open ${reminders === 1 ? 'reminder' : 'reminders'}</button>` : '',
      listeningSeconds ? `<span>${iconSvg('podcast', 17)} ${Math.ceil(listeningSeconds / 60)} min to hear</span>` : '',
      pinnedItems(state).length ? `<button data-action="toggle-pins">${iconSvg('pin', 17)} Pinned</button>` : '',
    ].join('');
    return renderWrittenEdition({
      title: date,
      tabs: designTabs,
      menu: briefMenuButton('ib'),
      season: seasonLine(state, now),
      shortRead: state.briefShortRead,
      status,
      facts,
      byline: selected.at ? `${selectedName} edition. Written ${selected.writer ? `by ${selected.writer} ` : ''}at ${editionTime(selected.at)}${selected.cutoff ? `, from everything received by ${editionTime(selected.cutoff)}` : ''}.` : '',
      sections: [
        ...(!state.briefShortRead && !rows.some(row => row.section === 'day') && renderDayStrip(state)
          ? [{ key: 'edition-day-strip', title: editionLabels.day, text: '', media: renderDayStrip(state) }] : []),
        ...rows.map(row => ({
        key: `edition-${row.section}`,
        title: editionLabels[row.section],
        text: editionText(row, sources, state.briefShortRead, true, state),
        media: row.section === 'media' && !state.briefShortRead ? renderMediaTiles(row, sources) : '',
        action: editionActions(state, row, sources, selected === edition && !edition.stale, true),
        // As the design's "Brief with image": a small figure beside the paragraph, captioned with what it shows.
        picture: row === pictured ? `<figure class="fig">${renderReaderPicture(picture)}<figcaption>${escapeHtml(picture.title)}</figcaption></figure>` : '',
        ...(row.section === 'day' && !state.briefShortRead ? { media: renderDayStrip(state) } : {}),
      }))],
      extras: renderGettingStarted(state, true),
    });
  }
  const status = message ? `<div role="status" class="edition-status${rows.length ? ' is-retained' : ''}${['unavailable', 'toolPaused', 'paused', 'recovered', 'deferred'].includes(edition.state) ? ' is-recovery' : ''}">
    ${writing ? preparationWave : ''}
    <div><p>${escapeHtml(edition.problem || message)}${!writing && edition.stale && stamp && rows.length ? ` Showing the ${stamp} edition.` : ''}</p>
      ${activity && (writing || edition.state === 'paused' || edition.state === 'unavailable') ? '<p>' + escapeHtml(activity) + '</p>' : ''}</div>
    ${edition.state === 'recovered' ? '<button type="button" class="btn" data-action="brief-edition-retry">Write missed edition</button>' : ''}
    ${edition.canRetry ? '<button type="button" class="btn" data-action="brief-edition-retry">Try again</button>' : ''}
    ${['off', 'toolPaused', 'paused', 'unavailable', 'deferred'].includes(edition.state) ? `<button type="button" class="btn" data-action="open-ai">${['toolPaused', 'paused'].includes(edition.state) ? 'Open AI settings' : 'Change model'}</button>` : ''}
  </div>` : '';
  return `<div class="brief brief-edition written-edition">
    <header class="written-head">
      <div class="written-title"><h1>${escapeHtml(date)}</h1>
        <div class="written-controls">${designTabs || (editionTabs ? `<div class="switch-tabs" role="group" aria-label="Today’s editions">${editionTabs}</div>` : '')}
          ${rows.length ? `<button type="button" class="btn written-short" data-action="brief-short-read" aria-pressed="${Boolean(state.briefShortRead)}">Short read</button>` : ''}
          ${briefMenuButton()}</div>
      </div>
      ${seasonLine(state, now)}
      ${status}
      <div class="edition-line">${renderWeatherNow(state)}
        ${replyCount ? `<button data-action="nav" data-section="mail">${iconSvg('mail', 15)} ${replyCount} ${replyCount === 1 ? 'reply' : 'replies'} waiting</button>` : ''}
        ${eventCount ? `<button data-action="nav" data-section="event">${iconSvg('calendar', 15)} ${eventCount} ${eventCount === 1 ? 'event' : 'events'} today</button>` : ''}
        ${reminders ? `<button data-action="nav" data-section="event">${reminders} open ${reminders === 1 ? 'reminder' : 'reminders'}</button>` : ''}
        ${listeningSeconds ? `<span class="edition-listening">${iconSvg('podcast', 15)} ${Math.ceil(listeningSeconds / 60)} min to hear</span>` : ''}
        ${pinnedItems(state).length ? `<button data-action="toggle-pins">${iconSvg('pin', 14)} Pinned</button>` : ''}
      </div>
      ${selected.at && rows.length ? `<p class="edition-byline">${selectedName} edition. Written ${selected.writer ? `by ${escapeHtml(selected.writer)} ` : ''}at ${editionTime(selected.at)}${selected.cutoff ? `, from sources received by ${editionTime(selected.cutoff)}` : ''}.</p>` : ''}
    </header>
    ${rows.length ? renderGettingStarted(state) : renderOverview(state)}
    ${rows.length ? rows.map(row => `<section class="edition-copy" data-key="edition-${row.section}">
      <h2>${editionLabels[row.section]}</h2><div class="edition-section-body">
        ${row === pictured ? `<div class="edition-picture">${renderReaderPicture(picture)}</div>` : ''}
        <p>${editionText(row, sources, state.briefShortRead)}</p>
        ${editionActions(state, row, sources, selected === edition && !edition.stale)}
      </div></section>`).join('')
      : openPlaces + renderGettingStarted(state)}
    ${rows.length ? renderEditionPriorities(state) : ''}
  </div>`;
}

/** Keep actions on the ranked page available from the written Brief. */
function renderEditionPriorities(state) {
  const priorities = renderOverview(state);
  if (!priorities) return '';
  const open = state.briefPrioritiesOpen;
  const nextPage = open && state.page && state.nextPage ? renderNextPage(state) : '';
  return `<section class="edition-priorities">
    <button type="button" class="btn" data-action="brief-toggle-priorities" aria-expanded="${open}" aria-controls="edition-priorities">Priorities and picks</button>
    <div id="edition-priorities" ${open ? '' : 'hidden'}>${open ? nextPage + priorities : ''}</div>
  </section>`;
}

/**
 * What the one-page Brief shows, taken from the same choices as before (briefOverview, the edition, the reading picks):
 * only where each thing stands changes (Test 8, decisions 1 to 4).
 */
/**
 * Waiting for you agrees with the lead (Test 8): every open mail the lead names is a row, and those come first, so the
 * row budget can never leave one out. Then the others. Each by its deadline, soonest first, then the newest. The order
 * follows from the mails themselves, so a mail that arrives takes its place without moving the others around.
 */
export function orderWaiting(waiting, named = [], byId = new Map(), now = Date.now()) {
  // The mails the lead names stand in the lead's own order: the one it calls most urgent first.
  const rank = new Map(named.map((id, index) => [id, index]));
  const extra = named.map(id => byId.get(id)).filter(item => item?.kind === 'mail' && item.status === 'active' && !item.private
    && !item.hiddenBy && (!item.mail?.box || item.mail.box === 'inbox') && !waiting.includes(item));
  const rows = [...new Map([...waiting, ...extra].map(item => [item.id, item])).values()].map(item => {
    const at = waitingMailDeadline(item);
    return { item, rank: rank.get(item.id) ?? Infinity, due: Number.isFinite(at) && at > now ? at : Infinity };
  });
  rows.sort((a, b) => a.rank - b.rank || a.due - b.due || (b.item.publishedAt || 0) - (a.item.publishedAt || 0));
  return rows.map(({ item }) => item);
}

export function boardParts(state, now = Date.now(), named = [], cited = []) {
  const { attention, events, pinned, shown, eligibleMail, feed, mail } = briefOverview(state, undefined, now, { designed: true });
  const showReminders = state.isServerMode && shown('reminders') && state.chosen?.modules?.some(mod => mod.id === 'reminders' && mod.on !== false);
  const scheduled = showReminders ? new Set(state.reminders?.open?.map(one => `reminder:${one.id}`)) : null;
  const priorities = scheduled ? attention.filter(({ entry, line }) => (entry || line).kind !== 'reminder' || !scheduled.has((entry || line).id)) : attention;
  const byId = new Map(state.items.map(item => [item.id, item]));
  // Repeated automated mails from one sender come as one row with a count, as in Mail: any of them stands for its head.
  const eligible = new Map(eligibleMail.map(item => [item.id, item]));
  const headOf = new Map(eligibleMail.flatMap(item => (item.mail?.repeatIds || [item.id]).map(one => [one, item.id])));
  const sharedWaiting = Array.isArray(state.waitingMail);
  const settled = sharedWaiting ? () => false : settledMail(state, now);
  const waiting = [];
  const cards = [];
  const dayEvents = [];
  const missed = new Map();
  const seen = new Set();
  for (const priority of [...priorities, ...eligibleMail.map(item => ({ line: { item: item.id } }))]) {
    const raw = priority.entry?.itemIds?.[0] || priority.line?.item;
    const id = headOf.get(raw) || raw;
    const item = eligible.get(id) || byId.get(id);
    const kind = (priority.entry || priority.line)?.kind;
    if (item?.kind === 'mail' || priority.entry?.kind === 'mail') {
      // Mail is never a card on the board: what needs the person is a row in Waiting for you, the rest is in Mail.
      if (item?.kind !== 'mail' || (sharedWaiting && !eligible.has(id)) || settled(item)) continue;
      if (priority.entry?.kind === 'mail') missed.set(id, priority.entry.id);
      if (!seen.has(id)) waiting.push(item);
      seen.add(id);
      continue;
    }
    // Today's events and the reminders have their own place in the Today column, so they are not said twice.
    if (!priority.entry && item?.kind === 'event' && shown('today')) dayEvents.push(item);
    else if (kind !== 'reminder' || !showReminders) cards.push(priority);
  }
  const other = cards.map(({ entry, line }) => (entry ? renderMissedItem(state, entry) : renderNeed(state, line)));
  // One row for each conversation, its newest message, as in Mail; then a sender's run of near-identical notices that
  // Mail had not grouped (an account kept from AI) is grouped here the same way.
  const newest = new Map();
  for (const item of waiting) {
    const key = inboxConversation(item);
    if ((newest.get(key)?.publishedAt ?? -Infinity) < (item.publishedAt || 0)) newest.set(key, item);
  }
  for (const item of waiting) if (newest.get(inboxConversation(item)) !== item) headOf.set(item.id, newest.get(inboxConversation(item)).id);
  const rows = sharedWaiting ? eligibleMail : collapseRepeatedRecords(waiting.filter(item => newest.get(inboxConversation(item)) === item));
  for (const row of rows) for (const one of row.mail?.repeatIds || []) if (one !== row.id) headOf.set(one, row.id);
  const leadNamed = [...new Set(named.map(id => headOf.get(id) || id))];
  const namedItems = sharedWaiting ? undefined : new Map([...byId, ...eligible, ...rows.map(row => [row.id, row])]);
  const ordered = orderWaiting(rows, leadNamed, namedItems, now).filter(item => !settled(item));
  for (const item of ordered) seen.add(item.id);
  const { stories, later } = memoOf(state, feed);
  const leads = stories.map(group => feed.find(item => item.id === group[0]?.id)).filter(Boolean);
  const picks = [...new Map([...leads, ...later].map(item => [item.id, item])).values()];
  // What is on the screen stays where it is; a newer pick that belongs above it is counted in the heading. Not while the
  // first sorting still runs: everything would be new.
  const hold = state.briefHold;
  const known = state.briefPicks?.done === false ? null : hold?.known;
  const media = mediaOf(state, picks, hold?.tiles);
  const freshTiles = hold?.tiles.length ? newAbove([...new Set([...mediaOf(state, picks), ...media])], hold.tiles, known, 3) : 0;
  const mediaIds = new Set(media.map(item => item.id));
  const chosen = [...new Map([...pinned, ...picks.filter(item => !['podcast', 'video'].includes(item.kind))]
    .filter(item => !mediaIds.has(item.id) && !seen.has(item.id)).map(item => [item.id, item])).values()];
  // A story the lead already tells (Test 8.1: SpaceX four times on one board) comes after the other top items: its
  // articles take a row only when nothing else is left. A story is its lead article and the copies under it.
  const storyOf = item => item.storyLead || item.id;
  const told = new Set(cited.flatMap(id => {
    const one = byId.get(id);
    return one ? [storyOf(one), ...(one.storyCopies || []).map(copy => copy.id)] : [id];
  }));
  const isTold = item => told.has(storyOf(item)) || told.has(item.id);
  const pins = new Set(pinned.map(item => item.id));
  const inOrder = [...chosen.filter(item => pins.has(item.id) || !isTold(item)), ...chosen.filter(item => !pins.has(item.id) && isTold(item))];
  // Finding 75: two of five rows were posts by one author. What is on the screen keeps its author's place.
  const single = items => onePerSource(items, item => item.kind === 'social' ? accountOf(item) : foldName(item.sourceLabel) || foldName(item.author) || item.id, item => pins.has(item.id));
  const worth = single(keepSeen(inOrder, hold?.rows, item => pins.has(item.id)));
  const freshRows = newAbove(single(inOrder), hold?.rows, known, BOARD.maxWorth);
  // Mail worth reading keeps its own heading: it is never mixed into the feed's picks.
  const fromMail = mail.filter(item => !seen.has(item.id) && !worth.includes(item));
  // New since the person last looked (state.js, seeBriefRows). A pin is there because they put it there.
  const arrived = new Set(state.briefSeen ? [...ordered, ...worth, ...fromMail].filter(item => !item.pinned && !pins.has(item.id) && !state.briefSeen.has(item.id)).map(item => item.id) : []);
  const today = shown('today') ? [...new Map([...events, ...dayEvents].map(item => [item.id, item])).values()]
    .sort((a, b) => (a.extra?.startsAt ?? 0) - (b.extra?.startsAt ?? 0)) : [];
  return { waiting: ordered, named: ordered.filter(item => leadNamed.includes(item.id)).length, missed, other: other.join(''), others: other.length, worth, fromMail, arrived, events: today, media, fresh: { rows: freshRows, tiles: freshTiles }, tickets: shown('today') };
}

const pauseText = (pause, now) => (pause?.reason === 'usage_pause' ? writingPausedText({ writingPaused: pause }, now) : pause?.message || 'Brief writing is paused.');

/** Under the whole edition: its fuller text is being written, there is none, or why it was not written. */
function longerWords(state, selected, now) {
  const { longer } = state.server.brief.edition;
  const key = editionKey(selected);
  if (state.briefLongerAsked === key || (longer?.key === key && longer.writing)) return 'Writing more…';
  if (selected.isLongerWritten) return selected.paragraphs.some(({ more }) => more) ? '' : 'There is nothing more for this edition.';
  if (longer?.key !== key) return '';
  if (longer.pause) return pauseText(longer.pause, now);
  return ['Couldn’t write more.', FAILURE_REASONS[longer.reason]].filter(Boolean).join(' ');
}

/** The fuller text under a paragraph, with its links, without what is about something the person has dealt with. */
function renderFuller(state, row, sources, part) {
  const more = row.more && withoutHandled(state, { ...row, ...row.more, suggestion: null }, sources);
  if (!more?.ids.every(id => sources.has(id))) return '';
  return more.text.split(/\n+/).map(text => `<p>${editionText({ ...more, text }, sources, false, true, state)}${renderEditionThumbs(state, part, [more], sources, 'is-end')}</p>`).join('');
}

/** What Refresh has to say now, or null. `isLong` needs lines of its own. */
function refreshWords(state, now) {
  const { edition } = state.server.brief;
  const { writing, failure } = edition.refresh || {};
  const { busy, note } = state.briefRefresh || {};
  const paused = pause => ({ isLong: true, text: pauseText(pause, now) });
  if (busy || writing) return { text: 'Writing a new edition…' };
  if (note?.why === 'nothing') return { text: note.since ? `Nothing new since ${editionTime(note.since)}.` : 'Nothing new.' };
  if (note?.why === 'recent') return { text: `You can refresh again at ${editionTime(note.availableAt)}.` };
  if (note?.why === 'busy') return { text: 'A new edition is being written.' };
  if (note?.why === 'paused') return paused(note.pause);
  if (!failure) return null;
  if (failure.pause) return paused(failure.pause);
  return { isLong: true, text: ['Couldn’t write a new edition.', FAILURE_REASONS[failure.reason]].filter(Boolean).join(' ') };
}

/** Refresh, in the header row and again, quietly, under the whole edition. While it waits it says when it can be used. */
function renderRefresh(state, now, isLink = false) {
  if (!canRefreshBrief(state)) return '';
  const { edition } = state.server.brief;
  const held = refreshHeld(edition, now) || (state.briefRefresh?.busy ? { title: 'A new edition is being written.' } : null);
  const title = held?.title || `Write a new edition now (${shortcutLabelOf(state.shortcuts, 'refreshBrief')})`;
  return `<button type="button" class="${isLink ? 'bl-again' : 'bl-refresh'}" data-action="brief-refresh" title="${escapeHtml(title)}"${held ? ' aria-disabled="true"' : ''}>${isLink ? '' : iconSvg('reset', 14)}<span>Refresh</span></button>`;
}

/** What the lead shows at rest: mail, what is trending, then what the writer put first. An older edition has no such order. */
export function shortRows(rows) {
  const placeOf = ({ section, order }) => (section === 'mail' ? -2 : section === 'trending' ? -1 : order ?? 0);
  return [...rows].sort((a, b) => placeOf(a) - placeOf(b)).slice(0, 3);
}

/** The lead: the edition's memo, three sentences at rest, the whole edition with "Longer" (decision 1, option A). */
function renderLead(state, { edition, selected, rows, dayRows = [], sources, note = '', now = Date.now() }) {
  if (!rows.length) return '';
  const long = Boolean(state.briefLonger);
  const others = [edition, ...(edition.history || [])].filter(record => record !== selected && editionKey(record) && record.paragraphs?.length)
    .sort((a, b) => editionKey(a) - editionKey(b));
  const name = editionName(selected);
  const partOf = section => `${editionKey(selected) || ''}:${section}`;
  const text = long
    ? [...dayRows, ...rows].map(row => {
      // Longer keeps what the writer suggested doing (Draft a reply, Listen later) under its paragraph.
      const act = editionActions(state, row, sources, selected === edition && !edition.stale, true);
      const part = partOf(row.section);
      return `<p>${editionTexts(row, sources, false, true, state).join('</p><p>')}${renderEditionThumbs(state, part, [row], sources, 'is-end')}</p>${renderFuller(state, row, sources, part)}${act ? `<div class="bl-act">${act}</div>` : ''}`;
    }).join('')
    : `<p>${shortRows(rows).map(row => editionText(row, sources, true, true, state)).join(' ')}</p>`;
  const earlier = others.length || state.writtenEditionSlot ? `<details class="bl-earlier"><summary>Earlier ${iconSvg('down', 13)}</summary><div class="bl-menu" role="menu">
${state.writtenEditionSlot ? `<button type="button" role="menuitem" data-action="brief-edition-slot" data-slot="${escapeHtml(String(editionKey(edition) || ''))}">Latest edition</button>` : ''}
${others.map(record => `<button type="button" role="menuitem" data-action="brief-edition-slot" data-slot="${editionKey(record)}">${escapeHtml(editionName(record))}</button>`).join('')}</div></details>` : '';
  // A part that went because its source is private, and whatever else needs more than a few words, has lines of its own
  // under the header row, so that it can always be read in full.
  const said = refreshWords(state, now);
  const wait = long ? longerWords(state, selected, now) : '';
  const words = said ? `<span>${escapeHtml(said.text)}</span>` : '';
  // A pause that the header row already names is not said twice: that line moves down, with its button.
  const isNoteUnder = Boolean(edition.withdrawn || (said?.isLong && note.includes(escapeHtml(said.text))));
  const under = [said?.isLong && !note.includes(escapeHtml(said.text)) ? words : '', isNoteUnder ? note : ''].filter(Boolean);
  const aside = said && !said.isLong ? words : isNoteUnder ? '' : note;
  const by = [selected.writer, selected.at && !selected.timed ? editionTime(selected.at) : ''].filter(Boolean).join(' · ');
  return `<section class="bl${long ? ' is-long' : ''}" aria-label="${escapeHtml(name)}"><div class="bl-head">${aiMark({ label: 'Written by AI' })}<b class="bl-name">${escapeHtml(name)}</b>
${aside ? `<span class="bl-note" role="status">${aside}</span>` : `<span class="bl-by">${escapeHtml(by)}</span>`}${earlier}${renderRefresh(state, now)}
<button type="button" class="bl-more" data-action="brief-longer" aria-expanded="${long}">${long ? 'Shorter Brief' : 'Longer Brief'}</button></div>
${under.map(line => `<p class="bl-under" role="status">${line}</p>`).join('')}<div class="bl-text">${text}${wait ? `<p class="bl-under bl-wait" role="status">${escapeHtml(wait)}</p>` : ''}${long ? renderRefresh(state, now, true) : ''}</div>${long ? '' : renderEditionThumbs(state, partOf('lead'), shortRows(rows), sources)}</section>`;
}

/** The one-page Brief, or nothing when another page stands in its place (pins, the first Brief, a search). */
export function renderBoardBrief(state, now = Date.now()) {
  const isWhole = !state.query?.trim() && state.statusFilter === 'active';
  if (!isWhole || state.pinsOpen) return '';
  const edition = state.server?.brief?.edition;
  let lead = '';
  let status = '';
  let named = [];
  let cited = [];
  let room = 0;
  const byKind = new Map(state.items.map(item => [item.id, item.kind]));
  if (edition) {
    const versions = [edition, ...(edition.history || [])];
    const chosen = versions.find(record => editionKey(record) && editionKey(record) === state.writtenEditionSlot);
    const sources = new Map(state.items.filter(item => !item.private && !item.hiddenBy && !item.lowered && !item.localLabel?.localOnly && !item.extra?.warning).map(item => [item.id, item]));
    const allRowsOf = record => (record?.paragraphs || []).map(row => withoutHandled(state, row, sources)).filter(row => row?.ids.length && row.ids.every(id => sources.has(id)));
    // What it says about the day stands in the Today column at rest; Longer shows it with the rest.
    const rowsOf = record => allRowsOf(record).filter(row => row.section !== 'day');
    const selected = chosen && rowsOf(chosen).length ? chosen : edition;
    const rawRows = rowsOf(selected);
    const sortingPause = edition.state !== 'writing' && edition.state !== 'off' ? pausedSortingInBrief(state, now) : null;
    const isUsagePaused = Boolean(edition.writingPaused) && (edition.reason === 'usage_pause' || !edition.problem);
    const writingPausedNow = edition.state === 'paused' || Boolean(edition.writingPaused) || Boolean(sortingPause);
    // While writing or sorting is paused, never present a thin edition (written while most of its window was unsorted) as the Brief.
    const hideThinLead = Boolean(selected.thin && writingPausedNow);
    const rows = hideThinLead ? [] : rawRows;
    // The mails the lead shows: its first three paragraphs at rest, all of them with Longer.
    named = (state.briefLonger ? rows : shortRows(rows)).flatMap(row => row.ids).filter(id => sources.get(id)?.kind === 'mail');
    // And the stories it tells, which Worth opening does not repeat while it has others.
    cited = (state.briefLonger ? rows : shortRows(rows)).flatMap(row => row.ids).filter(id => sources.get(id)?.kind !== 'mail');
    // Room is kept for every mail the lead named as written, so that when the person deals with one the next mail that
    // needs them takes its row, and Waiting for you does not shrink after each action.
    const written = hideThinLead ? [] : (selected.paragraphs || []).filter(row => row?.section !== 'day' && row.ids?.length);
    // A paragraph of the mail section cites only mail; that holds after the person archives it and it leaves the list.
    room = new Set((state.briefLonger ? written : shortRows(written)).flatMap(row => row.ids.filter(id => row.section === 'mail' || byKind.get(id) === 'mail'))).size;
    // While actively waiting for the first sort/write (not paused), show the dedicated first-run screen.
    // While writing or sorting is paused, keep the board so the pause line and picks are shown.
    if (edition.firstRun && !rows.length && !writingPausedNow) return '';
    const showSortingPause = Boolean(!rows.length && sortingPause && (isUsagePaused || !edition.problem));
    const writing = edition.state === 'writing' || (edition.state === 'waiting' && !showSortingPause && !isUsagePaused);
    const failed = ['unavailable', 'deferred'].includes(edition.state);
    // The first Brief has nothing to be written from: it is written from the last two days, and a new person is told so.
    const isFirstEmpty = edition.state === 'empty' && !edition.at && !edition.history?.length && !rows.length;
    const hasRecent = isFirstEmpty && state.items.some(item => ['reading', 'video', 'podcast', 'social', 'mail'].includes(item.kind) && item.publishedAt > now - FRESH_MS);
    // One calm line (Test 8, round 2). Nothing at all for someone who has not turned on a model yet: Getting started
    // and Settings say how, and the Brief does not scold.
    const message = edition.state === 'off' ? ''
      : showSortingPause ? [sortingPause.line.title, sortingPause.line.detail].filter(Boolean).join(' ')
      : edition.withdrawn ? editionWithdrawnText(edition)
      : isUsagePaused && (edition.state === 'paused' || !rows.length) ? writingPausedText(edition, now)
      : edition.problem || (edition.state === 'toolPaused' ? 'Intelligence is paused.'
      : edition.state === 'paused' && edition.failure === 'allowance' ? 'Today’s AI limit is used up, so this edition wasn’t written.'
      : edition.state === 'paused' ? writerPause(state.server.ai?.roles, now) || 'Brief writing is paused.'
      : edition.state === 'recovered' ? 'Intelligence is available again.'
      : writing ? (rows.length ? '' : 'Writing your Brief…')
      : isFirstEmpty && !edition.writingPaused ? (hasRecent ? 'Nothing to write your first Brief from yet.' : 'Nothing new in the last two days, so there’s no first Brief yet.')
      : editionWithdrawnText(edition)
        || writingPausedText(edition, now)
        || (failed ? `Couldn’t update your Brief. ${editionFailureText(edition)}`.trim() : ''));
    const writingPausedControls = () => {
      if (edition.writingPaused?.usagePause?.exhausted) {
        return '<button type="button" class="b t" data-action="open-setting" data-id="ai.use">Open AI settings</button>';
      }
      if (!rows.length) {
        return `<button type="button" class="b t" data-action="retry-sorting" data-id="sort-retry" data-kind="brief">Write now</button>${WRITING_PAUSED_CONTROL}`;
      }
      return WRITING_PAUSED_CONTROL;
    };
    const control = !message ? ''
      // Catch up shows favourites only, so without any it would be a dead end.
      : isFirstEmpty && !edition.writingPaused && !edition.problem && !showSortingPause ? `${state.feed?.favourites?.length || state.items.some(item => item.personFavourite) ? '<button type="button" class="b t" data-action="brief-catch-up">Catch up</button>' : ''}<button type="button" class="b t" data-action="nav" data-section="feed">Open Feed</button>`
      : showSortingPause ? renderPausedButtons(sortingPause, 'b t')
      : isUsagePaused && !edition.withdrawn && !writing ? writingPausedControls()
      : edition.canRetry ? '<button type="button" class="b t" data-action="brief-edition-retry">Try again</button>'
      : edition.state === 'recovered' ? '<button type="button" class="b t" data-action="brief-edition-retry">Write missed edition</button>'
      : failed ? '<button type="button" class="b t" data-action="open-menu" data-menu="design-activity" aria-haspopup="dialog">Details</button>'
      : ['paused', 'toolPaused'].includes(edition.state) ? '<button type="button" class="b t" data-action="nav" data-section="settings">AI settings</button>' : '';
    const line = message ? `<span title="${escapeHtml(message)}">${escapeHtml(message)}</span>${control}` : '';
    // With an earlier edition to show, the line takes the lead's by-line, so the rows below keep their place.
    lead = renderLead(state, { edition, selected, rows, dayRows: allRowsOf(selected).filter(row => row.section === 'day'), sources, note: line, now });
    status = line && !lead ? `<div class="bd-status${edition.withdrawn ? ' is-whole' : ''}" role="status">${line}</div>` : '';
  }
  const health = currentHealth(state);
  const notices = (state.isServerMode ? noticeOfAi(state, health) : '')
    + (state.server.mail?.needAttention ? '<p class="notice-line" role="status"><span>Mail needs you to sign in again.</span><button type="button" class="fallback-link" data-action="nav" data-section="mail">Open Mail</button></p>' : '')
    // Under the columns it began below the bottom of the window.
    + renderNewAgents(state);
  const parts = boardParts(state, Date.now(), named, cited);
  // The board fills by itself as sorting goes on (Test 8); only a pick that belongs above what is on the screen waits
  // behind "1 new" in the heading of its section.
  const top = notices ? `<div class="retained-ui bd-notices">${notices}</div>` : '';
  const suggestions = renderSuggestions(state.server.layout, state.suggestionBusy, state.server.ai?.learningPause, state) + renderRuleProposal(state);
  return renderBoard(state, {
    pins: pinnedItems(state).length,
    lead,
    status,
    ...parts,
    tickets: ((wallet) => (wallet ? `<div class="retained-ui">${wallet}</div>` : ''))(parts.tickets ? renderTicketWallet(state).trim() : ''),
    named: Math.max(parts.named, Math.min(room, parts.waiting.length)),
    other: parts.other ? `<div class="retained-ui col bd-other">${parts.other}</div>` : '',
    top,
    extras: `${suggestions ? `<div class="retained-ui">${suggestions}</div>` : ''}${renderGettingStarted(state, true)}`,
  });
}
