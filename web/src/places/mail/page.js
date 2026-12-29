import { renderListRows } from '../../shared/listWindow.js';
import { disclosureOpen } from '../../frame/view.js';
import { renderListView } from '../../design/listView.js';
import { renderDesignList } from '../../design/layout.js';
/** The list of mail, as `counterphase serve` shows it. The demo and a snapshot have the list of the frame. */
import { FALLBACK_NOTE, FALLBACK_TOOLTIP } from '../../shared/agentFirst.js';
import { currentHealth } from '../../frame/banners.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg, voiceWaveSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { renderField } from '../../shared/parts.js';
import { MAIL_SECTIONS } from '../../shared/sectionChoices.js';
import { renderFavouritesEmpty, renderFavouritesPair } from '../../shared/favouritesToggle.js';
import { renderGroup } from '../../shared/row.js';
import { accountsOf, boxesIn, canShowFavouriteSenders, chosenAccount, isFavouriteSendersOnly, isPlain, isWithAgent, listQuery, mailTime, shownSources, showsSharedScope } from './list.js';
import { withoutSignInWords } from './groupBy.js';
import { displayedInboxGroups } from './inboxReview.js';
import { renderMailCard, renderMailCompact, renderMailLine, renderSenderMark } from './rows.js';
import { renderMailSelection } from './selection.js';
import { INBOX_GROUPINGS, inboxGroupingOf, isInboxView, KNOWING_CAP, knowingRows } from './grouping.js';

import { renderMailHighlights, INBOX_LOOKS, inboxLookOf } from './highlights.js';
import { renderFollowUps } from './followUps.js';
import { renderUpdateList } from '../../shared/listHold.js';
import { listLine, privateLine, sortingJobsOf, unsortedHeading } from '../../shared/sortingStatus.js';
import { isSortedConversation, isSortingOff } from '../../shared/sorted.js';
import { renderSortingLine, renderUnsortedAction, renderUnsortedHeading } from '../../design/sortingViews.js';
import { finishedTimes } from '../../frame/sortingWatch.js';
import { renderSectionRefreshButton, renderSectionRefreshStatus } from '../../frame/sectionRefresh.js';
import { renderCodes, renderDueToday, renderJustIn } from './justIn.js';
import { buildTrackingModel } from './trackingRoute.js';

export function renderMailPage(state, designed = false) {
  if (designed) return renderDesignList({
    label: 'Messages',
    controls: renderHead(state, true) + renderNotes(state, true),
    rows: renderRows(state, true),
  });
  return `${renderHead(state)}${renderNotes(state)}${renderRows(state)}`;
}

/** An account with the agent is simply Mail. Any other says which one it is. */
export function mailTitle(state) {
  const { folder } = state.mail;
  if (state.statusFilter === 'folder' && folder) return folder.name;
  return chosenAccount(state)?.label || 'Mail';
}

function renderHead(state, designed = false) {
  const box = boxesIn(state).find(({ id }) => id === state.statusFilter)?.label;
  const accountTitle = state.statusFilter === 'active' && chosenAccount(state)?.label;
  const title = escapeHtml(accountTitle || box || mailTitle(state));
  const searchLabel = ['folder', 'done', 'sent', 'drafts'].includes(state.statusFilter) ? 'Search this folder' : 'Filter mail';
  const look = inboxLookOf(state);
  const arrivals = (look === 'highlights' ? state.mail.inboxReview?.pendingHighlights : state.mail.inboxReview?.pendingArrivals) || 0;
  const favouritesOnly = isFavouriteSendersOnly(state);
  const incoming = (favouritesOnly ? state.mail.inboxReview?.pendingFavourites : state.mail.inboxReview?.pendingPriority) || 0;
  const accounts = accountsOf(state);
  const canCompose = accounts.length && !state.server.snapshotProblem;
  const showCheck = state.statusFilter !== 'folder';
  const hasOtherAccounts = !chosenAccount(state) && accounts.some((account) => !isWithAgent(account));
  const layoutSwitch = hasPageLayoutSwitch(state, designed)
    ? `<div class="list-view-line">${renderListView('mail-presentation', 'Mail layout', mailPresentationOf(state))}</div>` : '';
  const grouping = inboxGroupingOf(state);
  // Another grouping shows what arrives at once, so nothing waits to be shown.
  const newButton = look === 'inbox' && grouping !== 'priority' ? '' : isInboxView(state) && look === 'inbox' && incoming ? `<button type="button" class="text-btn mail-new-priority" data-action="mail-box" data-status="active" data-show-priority aria-label="Show ${incoming} new in Needs a reply">Show ${incoming} new</button>` : isInboxView(state) && arrivals ? `<button type="button" class="text-btn" data-action="mail-inbox-arrivals">Show ${arrivals} new</button>` : '';
  const write = state.isReadOnly || !canCompose ? '' : `<button type="button" class="${designed ? 'b p' : 'text-btn mail-head-action is-write'}" data-action="mail-write" title="New message (${escapeHtml(shortcutLabelOf(state.shortcuts, 'newMessage'))})" aria-label="Compose new message">${iconSvg('pencil', 18)}<span>Write</span></button>`;
  const field = designed ? withMic(`<input type="search" id="search-input" aria-label="${searchLabel}" placeholder="${searchLabel}" value="${escapeHtml(state.query)}" style="border-radius: 99px; width: 100%; min-width: 0px;">`) : renderField({ id: 'search-input', label: searchLabel, value: state.query, icon: 'search', clear: 'clear-search' });
  const accountButton = `<h1${designed ? ' style="margin-right: auto;"' : ''}><button type="button" class="${designed ? 'fs' : 'account-btn'}" data-action="open-menu" data-menu="mailAccounts" aria-haspopup="menu" aria-label="${title}. Choose an account or folder"><span>${title}</span>${iconSvg('down', 15)}</button></h1>`;
  if (designed) {
    // As in the design of 21 December (04-mail.html): title, sort menu and Write; then the filter and Cards/List.
    // Check mail now is in the Inbox menu.
    const sort = isInboxView(state) ? `<button type="button" class="feed-sort mail-sort" data-action="open-menu" data-menu="mailSort" aria-haspopup="menu" aria-label="Sort: ${look === 'newest' ? 'Newest' : 'Priority'}"><span class="fvo-lb">${look === 'newest' ? 'Newest' : 'Priority'}</span>${iconSvg('down', 15)}</button>` : '';
    // Newest first has no groups.
    const groupBy = isInboxView(state) && look === 'inbox' ? `<button type="button" class="feed-sort mail-sort mail-group-by" data-action="open-menu" data-menu="mailGroup" aria-haspopup="menu" aria-label="Group by: ${INBOX_GROUPINGS[grouping]}"><span class="fvo-lb">${grouping === 'priority' ? 'Group' : INBOX_GROUPINGS[grouping]}</span>${iconSvg('down', 15)}</button>` : '';
    // The star is joined to Group, and to the sort where there are no groups.
    return `
    <header class="mail-design-head">
      <div class="row">${accountButton}<div class="row">${newButton}${canShowFavouriteSenders(state) ? groupBy ? sort + renderFavouritesPair('mail', favouritesOnly, groupBy) : renderFavouritesPair('mail', favouritesOnly, sort) : sort + groupBy}${write}</div></div>
      ${state.isReadOnly ? '<p class="mail-list-note">Read-only mail. Refresh and compose in the connected app.</p>' : ''}
      ${hasOtherAccounts ? '<p class="mail-list-note">Showing accounts shared with your agent. Choose a private account from the Mail menu.</p>' : ''}
      <div class="row mail-filter-line"><div class="list-find">${field}</div>${layoutSwitch}</div>
      ${isInboxView(state) && look === 'inbox' && state.mailSelection ? `<div class="mail-inbox-tools">${renderMailSelection(state)}</div>` : ''}
      ${showCheck ? renderSectionRefreshStatus(state, 'mail') : ''}
    </header>`;
  }
  return `
    <header class="list-head tone-mail">
      <div class="list-title">
        ${accountButton}
        <div class="mail-head-actions">
          ${showCheck ? renderSectionRefreshButton(state, 'mail') : ''}
          ${newButton}
          ${write}
        </div>
      </div>
      ${state.isReadOnly ? '<p class="mail-list-note">Read-only mail. Refresh and compose in the connected app.</p>' : ''}
      ${hasOtherAccounts ? '<p class="mail-list-note">Showing accounts shared with your agent. Choose a private account from the Mail menu.</p>' : ''}
      <div class="mail-filter-row"><div class="list-find">${field}</div>
      ${isInboxView(state) ? `<div class="mail-inbox-views">
        <div class="switch-tabs" role="group" aria-label="Inbox view">
          ${Object.entries(INBOX_LOOKS).filter(([id]) => id !== 'highlights').map(([id, label]) => `<button type="button" data-key="mail-look-${id}" data-action="mail-inbox-look" data-look="${id}" aria-pressed="${id === look}">${id === 'inbox' ? 'Priority' : id === 'newest' ? 'Newest' : label}</button>`).join('')}
        </div>
      </div>` : ''}
      </div>
      ${isInboxView(state) && look === 'inbox' && state.mailSelection ? `<div class="mail-inbox-tools">
        ${renderMailSelection(state)}
      </div>` : ''}
      ${showCheck ? renderSectionRefreshStatus(state, 'mail') : ''}
    </header>`;
}

/** Mail opens in List until the person chooses Cards (design direction (b)). */
export const mailPresentationOf = (state) => state.mail?.presentation || 'list';

function renderMailFallback(state) {
  if (isPlain(state) || state.server.mail?.sorting?.problem) return '';
  const fb = state.server?.ai?.fallback?.areas?.mail;
  if (!fb?.active || fb.budgetUsedUp) return '';
  const tip = fb.tooltip || FALLBACK_TOOLTIP;
  return `<p class="feed-fallback-meta" role="status" title="${escapeHtml(tip)}">${escapeHtml(fb.note || FALLBACK_NOTE)}</p>`;
}

export function renderMailSorting(state) {
  if (isPlain(state)) return '';
  // The status contract's line above the list says it instead (renderSortingStatus).
  if (sortingJobsOf(state.server).mail) return '';
  const { activeBatch, waiting, problem, usagePause } = state.server.mail?.sorting || {};
  const label = state.server.ai?.mailSortingLabel;
  const count = n => n === 1 ? '1 message' : `${n} messages`;
  let line;
  if (activeBatch) line = `${activeBatch.by} is sorting ${count(activeBatch.count)}.`;
  else if (problem) line = problem;
  else if (usagePause && waiting) line = 'Automatic sorting paused at your usage setting.';
  else {
    const fallback = renderMailFallback(state);
    if (fallback) return fallback;
    if (waiting && label) line = `${count(waiting)} queued for ${label}.`;
  }
  return line ? `<p class="no-ai mail-sort-status" role="status">${voiceWaveSvg(14)}<span>${escapeHtml(line)}</span><button type="button" class="text-btn" data-action="open-ai">AI settings</button></p>` : '';
}

function renderNotes(state, designed = false) {
  const account = chosenAccount(state);
  const { changes = {} } = state.server.mail || {};
  const health = currentHealth(state);
  const scope = shownSources(state);
  const scopedAccounts = accountsOf(state).filter(({ source }) => !scope || scope.has(source));
  const locked = scopedAccounts.some(({ credentialStoreUnavailable }) => credentialStoreUnavailable);
  const shownInBanner = new Set(health.accountAlerts.map((a) => a.source));
  const failed = health.offline
    ? []
    : scopedAccounts.filter(({ source, state: now, credentialStoreUnavailable }) => !credentialStoreUnavailable && now && !['ok', 'ready', 'working', 'waiting', 'checking'].includes(now) && !shownInBanner.has(source));
  return `
    ${
      account && isPlain(state)
        ? `<p class="no-ai">${iconSvg('lock', 14)}<span>${account.aiAnswered === false ? 'Private until you choose.' : 'Private.'} Counterphase won’t ask your agent to read, sort or summarise this mail.</span><button type="button" class="text-btn" data-action="open-mail">Change</button></p>`
        : ''
    }
    ${state.server.mail?.missingAccounts && (state.visibleItems.length || scopedAccounts.length) ? mailStatus('Some Mail account settings are missing', 'Restore access to previously downloaded mail from Mail accounts.', 'connect-mail', 'Open Mail accounts') : ''}
    ${locked && state.visibleItems.length ? mailStatus('Mail can’t read the credential store', 'Check that your credential store is unlocked, then refresh Mail. If you started Counterphase over SSH on a Mac, restart it from Terminal on that Mac.', 'section-refresh', 'Refresh Mail') : ''}
    ${state.server.snapshotProblem && state.visibleItems.length ? mailStatus('Mail may be out of date', 'Counterphase couldn’t load the latest mailbox view.', 'mail-reload', 'Try again') : ''}
    ${designed ? '' : renderMailSorting(state)}
    ${isFavouriteSendersOnly(state) ? '' : renderFollowUps(state)}
    ${renderOutboxQueue(state)}
    ${renderUnsent(state)}
    ${changes.refused ? `<p class="no-ai is-problem" role="status">${iconSvg('need', 14)}<span>${escapeHtml(changes.refused)}</span><button type="button" class="text-btn" data-action="mail-noted">OK</button></p>` : ''}
    ${changes.waiting ? `<p class="no-ai" role="status">${iconSvg('later', 14)}<span>${changes.waiting === 1 ? 'One change waits' : `${changes.waiting} changes wait`} until your mailbox can be reached.</span></p>` : ''}
    ${failed.length && state.visibleItems.length ? `<p class="no-ai is-problem" role="status">${iconSvg('need', 14)}<span>${failed.length === 1 ? `${escapeHtml(failed[0].label)} cannot be reached. This is the mail from before.` : `${failed.length} accounts cannot be reached. This is the mail from before.`}</span><button type="button" class="text-btn" data-action="open-mail">Open accounts</button></p>` : ''}`;
}

/** Queued mail approved by the person to send once the connection returns. */
function renderOutboxQueue(state) {
  const queued = (state.server.mail?.writing || []).filter((one) => one.state === 'queued' || (one.state === 'sending' && one.queuedAt));
  if (!queued.length) return '';
  const heading = queued.length === 1 ? 'Outbox · 1 waiting' : `Outbox · ${queued.length} waiting`;
  return `
    <section class="outbox-queue" role="region" aria-label="Outbox">
      <div class="outbox-queue-head">
        ${iconSvg('later', 14)}
        <strong>${escapeHtml(heading)}</strong>
        <span class="outbox-queue-sub">Counterphase tries to send queued messages when you’re back online. If it can’t confirm a send, it asks you to check.</span>
      </div>
      <ul class="outbox-queue-list">
        ${queued.map((one) => {
          const inFlight = one.state === 'sending';
          return `
          <li class="outbox-queue-row" data-outbox-id="${escapeHtml(one.id)}">
            <button type="button" class="outbox-queue-open" data-action="open-outbox-draft" data-id="${escapeHtml(one.id)}">
              <span class="outbox-queue-subject">${escapeHtml(one.subject || '(no subject)')}</span>
              <span class="outbox-queue-meta">${escapeHtml([one.to ? `To ${one.to}` : '', inFlight ? 'Sending…' : 'Waiting for connection'].filter(Boolean).join(' · '))}</span>
            </button>
            ${inFlight ? '' : `<button type="button" class="text-btn outbox-queue-cancel" data-action="draft-cancel" data-id="${escapeHtml(one.id)}">Cancel</button>`}
          </li>`;
        }).join('')}
      </ul>
    </section>`;
}

/** What did not go out, or perhaps did. In Drafts each row says so itself. */
function renderUnsent(state) {
  if (state.statusFilter === 'drafts') return '';
  const unsent = (state.server.mail?.writing || []).filter((one) => ['refused', 'unsure'].includes(one.state));
  if (!unsent.length) return '';
  const words = unsent.length > 1 ? `${unsent.length} mails were not sent, or perhaps not.` : `“${escapeHtml(unsent[0].subject || '(no subject)')}” was ${unsent[0].state === 'unsure' ? 'perhaps not' : 'not'} sent.`;
  return `<p class="no-ai is-problem" role="status">${iconSvg('need', 14)}<span>${words}</span><button type="button" class="text-btn" data-action="mail-box" data-status="drafts">Open Drafts</button></p>`;
}

const line = (title, text = '') => `<div class="list-end">${title ? `<h2>${title}</h2>` : ''}${text ? `<p>${text}</p>` : ''}</div>`;

function mailStatus(title, text, action, label) {
  return `<div class="list-end mail-status" role="status"><h2>${title}</h2><p>${text}</p>${action ? `<button type="button" class="pill-btn" data-action="${action}"${action === 'section-refresh' ? ' data-section="mail"' : ''}>${label}</button>` : ''}</div>`;
}

function unavailableMail(state) {
  if (state.isReadOnly) return '';
  const { mail, snapshotProblem } = state.server;
  if (snapshotProblem === 'access_denied') return mailStatus('This page has lost access', 'Open Mail again from Counterphase.');
  if (snapshotProblem) return mailStatus('Couldn’t load Mail', 'Check that Counterphase is running, then try again.', 'mail-reload', 'Try again');
  if (!state.ready) return mailStatus('Loading Mail…', '');
  if (!Array.isArray(mail?.list)) return mailStatus('Mail is unavailable', 'Restart Counterphase, then open Mail again.', 'mail-reload', 'Try again');
  if (!mail.list.length) {
    if (mail.missingAccounts) return mailStatus('Mail account settings are missing', 'Enter the same sign-in details in Mail accounts to restore access to downloaded mail.', 'connect-mail', 'Open Mail accounts');
    return mailStatus('Connect your mail', 'Add an account to see your inbox.', 'connect-mail', 'Connect your mail');
  }
  const scope = shownSources(state);
  const accounts = mail.list.filter(({ source }) => !scope || scope.has(source));
  if (accounts.some(({ credentialStoreUnavailable }) => credentialStoreUnavailable)) {
    return mailStatus('Mail can’t read the credential store', 'Check that your credential store is unlocked, then refresh Mail. If you started Counterphase over SSH on a Mac, restart it from Terminal on that Mac.', 'section-refresh', 'Refresh Mail');
  }
  if (currentHealth(state).offline) return mailStatus('Mail is offline', 'Reconnect to the internet to check your inbox.', 'connectivity-retry', 'Try again');
  if (accounts.some(({ state }) => ['attention', 'waiting'].includes(state))) {
    return mailStatus('Couldn’t check this mailbox', 'Open Mail accounts to see the connection details.', 'open-mail', 'Open Mail accounts');
  }
  if (accounts.some(({ state, checkedAt }) => state === 'new' || (state === 'checking' && !Number.isFinite(checkedAt)))) {
    return mailStatus('Checking Mail…', 'Messages will appear when the first check finishes.');
  }
  return '';
}

const EMPTY = {
  active: 'No conversations in this inbox.',
  later: 'Nothing for later.',
  drafts: 'No drafts.',
  sent: 'Nothing sent yet.',
  done: 'Nothing archived.',
  folder: 'This folder is empty.',
  hidden: 'No rule hides mail now.',
};

/** The line above the Mail list in Priority, from the Mail sorting job, and "Update list" while the list is read. */
function renderSortingStatus(state) {
  const job = sortingJobsOf(state.server).mail || null;
  const line = listLine(job, 'mail', { finishedAt: finishedTimes().mail, counted: false });
  const accounts = job?.privateAccounts > 0 && line && line.tone !== 'done' && !(job.state === 'off' && job.reason === 'private')
    ? `<p class="sst-note">${escapeHtml(privateLine(job.privateAccounts))}</p>` : '';
  return renderSortingLine(line, 'mail', accounts) + renderUpdateList((isFavouriteSendersOnly(state) ? state.mail.inboxReview?.pendingSortedFavourites : state.mail.inboxReview?.pendingSorted) || 0, 'mail');
}

/** The page has one Cards and List switch. Where it shows, it sets the newsletters too, so their own switch goes. */
const hasPageLayoutSwitch = (state, designed) => designed && isInboxView(state) && inboxLookOf(state) === 'inbox' && !state.isReadOnly;

const sameSenderRows = { keyOf: ([item]) => item.id, idsOf: (run) => run.map(({ id }) => id), estimate: 95 };

function renderRows(state, designed = false) {
  const { visibleItems: items, query, statusFilter } = state;
  if (!items.length) {
    const unavailable = unavailableMail(state);
    if (unavailable) return unavailable;
  }
  if (query.trim()) return renderFound(state, items);
  const favouritesOnly = isFavouriteSendersOnly(state);
  if (statusFilter !== 'active' || listQuery(state)) return renderListed(state, items);
  if (inboxLookOf(state) === 'highlights') return renderMailHighlights(state, items);
  if (inboxLookOf(state) === 'newest' && items.length) return `<div class="item-list is-plain">${renderListRows(state, 'mail-newest', items, (item) => renderMailLine(state, item))}</div>`;
  if (!items.length && favouritesOnly) return renderNoFavourites();
  if (!items.length) {
    const routed = inboxLookOf(state) === 'inbox' && !isPlain(state) ? buildTrackingModel(state).routedItems : [];
    if (routed.length) {
      const tops = renderJustIn(state) + renderCodes(state) + renderDueToday(state);
      return `${tops ? `<div class="tops">${tops}</div>` : ''}${renderSortingStatus(state)}<div class="groups">${renderOrdersAndReceiptsRow(state)}</div>`;
    }
    const sources = shownSources(state);
    const isOtherInbox = ({ kind, mail, status, hiddenBy }) =>
      kind === 'mail' && status === 'active' && !hiddenBy && mail?.box === 'inbox' && !sources?.has(mail.account);
    if (accountsOf(state).length > 1 && state.items.some(isOtherInbox)) {
      return mailStatus('No conversations in this inbox', 'Use the Mail menu to check another account.');
    }
    return mailStatus('Nothing waiting', 'New messages will appear here.');
  }
  const mode = inboxGroupingOf(state);
  if (mode !== 'priority') return renderGrouped(state, items);
  // An account without an agent has a plain list. What rules recognised is shown there all the same.
  if (isPlain(state)) {
    const tops = isInboxView(state) && !favouritesOnly ? renderJustIn(state) + renderCodes(state) + renderDueToday(state) : '';
    return `${tops ? `<div class="tops">${tops}</div>` : ''}${flat(state, items)}`;
  }

  const groups = displayedInboxGroups(state, items);
  const headings = { knowing: 'Worth knowing' };
  const seen = new Set();
  const { rows: allKnowing, newsletters } = knowingRows(groups);
  // Worth knowing ends. What does not fit waits under Lower priority.
  const knowing = allKnowing.slice(0, KNOWING_CAP);
  const overflow = allKnowing.slice(KNOWING_CAP);
  const knowingMarkup = knowing.length || newsletters.length ? `<section class="mail-knowing" data-drop-section="recent">
    ${knowing.length ? `<h2 class="mail-category-heading g2">Worth knowing</h2>
    <div class="item-list">${renderListRows(state, 'mail-knowing', knowing, ([item, ...others]) => renderMailCompact(state, item, { section: 'knowing', alertCount: others.length + 1 }), sameSenderRows)}</div>` : ''}
    ${newsletters.length ? renderNewsletterShelf(state, newsletters, !hasPageLayoutSwitch(state, designed)) : ''}
  </section>` : '';
  const render = (group) => {
    const title = headings[group.section];
    const head = title && !seen.has(group.section)
      ? `<h2 class="mail-category-heading g2">${title}</h2>` : '';
    if (head) seen.add(group.section);
    const featured = new Set(group.rowKind === 'card' && mailPresentationOf(state) !== 'list' ? group.items.slice(0, 3).map(({ id }) => id) : []);
    const renderRow = (state, item, options) => (featured.has(item.id) ? renderMailCard : renderMailCompact)(state, item, options);
    // The shared count only where the list shows the same accounts; narrowed to one account, the heading counts that one.
    const countText = group.id === 'matters' && !favouritesOnly && state.waitingMail && showsSharedScope(state) ? String(state.waitingMail.length) : group.countText;
    let status = null;
    if (group.id === 'new') {
      const job = sortingJobsOf(state.server).mail;
      const shown = group.items.filter((item) => !isSortedConversation(item, { sortingOff: isSortingOff(job) })).length;
      const heading = unsortedHeading(job, 'mail', { shown, held: group.items.length - shown });
      status = { titleHtml: renderUnsortedHeading(heading), label: 'Not sorted yet', statusAction: renderUnsortedAction(heading, 'mail') };
    }
    return `${head}${renderGroup(state, { ...group, ...status, countText, dropSection: Object.hasOwn(MAIL_SECTIONS, group.id) ? group.id : undefined, action: (status?.statusAction || '') + (state.isReadOnly ? '' : renderArchiveAll(state, group)) }, renderRow)}`;
  };
  const tops = isInboxView(state) && !favouritesOnly ? renderJustIn(state) + renderCodes(state) + renderDueToday(state) : '';
  const status = isInboxView(state) ? (tops ? `<div class="tops">${tops}</div>` : '') + renderSortingStatus(state) : '';
  const held = groups.filter(({ section, id }) => section === 'held' && id !== 'new');
  const lower = [...overflow.flat(), ...held.flatMap(({ items }) => items)];
  const visible = groups.filter((group) => !held.includes(group));
  const upper = visible.filter(({ section }) => section !== 'knowing');
  const overflowMarkup = overflow.length ? `<div class="item-list">${renderListRows(state, 'mail-priority-overflow', overflow, ([item, ...others]) => renderMailCompact(state, item, { section: 'knowing', alertCount: others.length + 1 }), sameSenderRows)}</div>` : '';
  const trackingFoot = isInboxView(state) && !favouritesOnly ? renderOrdersAndReceiptsRow(state) : '';
  return `${status}<div class="groups">${upper.filter(({ section }) => section !== 'held').map(render).join('')}${knowingMarkup}
    ${lower.length ? `<details class="mail-lower-priority" data-key="mail-lower-priority" data-remember="mail-lower-priority"${disclosureOpen(state, 'mail-lower-priority', lower.some(({ id }) => id === state.selectedId)) ? ' open' : ''}>
      <summary class="fold"><span class="lgs priority-avatars">${lower.slice(0, 3).map((item) => renderSenderMark(item, true)).join('')}</span>Lower priority<span class="mute" style="font-weight: 400;">${lower.length}</span><span class="push mute fold-show" style="font-weight: 500;">Show</span><span class="push mute fold-hide" style="font-weight: 500;">Hide</span></summary>
      ${overflowMarkup}${held.map(render).join('')}
    </details>` : ''}
    ${upper.filter(({ section }) => section === 'held').map(render).join('')}
    ${trackingFoot}
  </div>`;
}

const renderNoFavourites = () => renderFavouritesEmpty('mail', 'No mail here from a favourite sender.', { how: 'To add one, open the ··· menu of their mail and choose “Add to favourites”.' });

/** Single fold row at the foot of Mail Priority pointing to the Tracking panel. */
function renderOrdersAndReceiptsRow(state) {
  const model = buildTrackingModel(state);
  const count = model.routedItems.length
    || (model.today.length + model.onTheWay.length + model.bookings.length + model.receipts.length + model.returns.length + model.delivered.length);
  if (!count) return '';
  const tileItems = model.routedItems.slice(0, 3);
  const tiles = tileItems.length
    ? `<span class="lgs priority-avatars">${tileItems.map((item) => renderSenderMark(item, true)).join('')}</span>`
    : '';
  return `<button type="button" class="fold tr" data-action="tracking-open-panel" data-key="mail-orders-receipts" aria-label="Orders and receipts, ${count}. Open Tracking">${tiles}Orders and receipts<span class="mute" style="font-weight: 400;">${count}</span><em>Tracking ${iconSvg('forward', 13)}</em></button>`;
}

/**
 * Newsletters as cards or as a list. Until the person chooses, the width of the list decides (newsletters.css): a list
 * below 520 px, where cards would be narrow and their headlines long, cards above.
 */
function renderNewsletterShelf(state, runs, hasOwnSwitch = true) {
  const render = ([item, ...editions]) => renderMailCompact(state, item, { section: 'knowing', editionCount: editions.length + 1 });
  // Where the page has its one switch, newsletters follow it until the person chooses for them.
  const view = state.mail.newsletterView || (hasOwnSwitch ? 'auto' : mailPresentationOf(state));
  const choice = (id, label) => `<button type="button" data-action="mail-newsletter-view" data-view="${id}" aria-pressed="${view === id}">${label}</button>`;
  return `<section class="mail-shelf is-${view}">
    <h3><span>Newsletters</span>${state.isReadOnly || !hasOwnSwitch ? '' : `<span class="nlv" role="group" aria-label="Show newsletters as">${choice('cards', 'Cards')}${choice('list', 'List')}</span>`}</h3>
    <div class="item-list mail-shelf-grid shf">${runs.slice(0, 4).map(render).join('')}</div>
    ${runs.length > 4 ? `<details class="mail-shelf-more" data-key="mail-shelf-more" data-remember="mail-shelf-more"${disclosureOpen(state, 'mail-shelf-more', runs.slice(4).some((run) => run.some(({ id }) => id === state.selectedId))) ? ' open' : ''}>
      <summary class="fold">All newsletters<span class="mute" style="font-weight: 400;">${runs.length}</span><span class="push mute fold-show" style="font-weight: 500;">Show</span><span class="push mute fold-hide" style="font-weight: 500;">Hide</span></summary>
      <div class="item-list mail-shelf-grid shf">${renderListRows(state, 'mail-all-newsletters', runs.slice(4), render, sameSenderRows)}</div></details>` : ''}
  </section>`;
}

/** By type, topic or sender: the same folds, rows and bulk archive as the groups of Importance. */
function renderGrouped(state, items) {
  const renderRow = (state, item, group) => renderMailCompact(state, withoutSignInWords(item), { ...group, hasTracking: true });
  return `<div class="groups">${displayedInboxGroups(state, items)
    .map((group) => renderGroup(state, { ...group, action: state.isReadOnly ? '' : renderArchiveAll(state, group) }, renderRow)).join('')}</div>`;
}

const renderArchiveAll = (state, { id, title, items, section }) => {
  const label = `Archive all ${items.length} in ${title}`;
  const key = shortcutLabelOf(state.shortcuts, 'done');
  const showLabel = section === 'held' && id !== 'new';
  return `<button type="button" class="icon-btn group-act${showLabel ? ' is-labelled' : ''}" data-action="mail-archive-all" data-id="${id}" title="${escapeHtml(key ? `${label} (${key})` : label)}" aria-label="${escapeHtml(label)}">${showLabel ? 'Archive all' : iconSvg('archive', 16)}</button>`;
};

const flat = (state, items) => `<div class="item-list is-plain">${renderListRows(state, 'mail-flat', items, (item) => (isPlain(state) || state.statusFilter !== 'active' || inboxLookOf(state) === 'newest' ? renderMailLine : renderMailCard)(state, item))}</div>`;

/** Results of every list together, and at the end the way to older mail. */
function renderFound(state, items) {
  const key = listQuery(state);
  const { hasMore, isLoading, isFinding, isWhole, isAnswered, message } = (key && state.mail.lists[key]) || {};
  const days = state.server.mail?.settings?.days || 90;
  if (!items.length && message && !isFinding && !isAnswered) {
    return mailStatus('Couldn’t search Mail', 'Check your connection, then try again.', 'mail-search-retry', 'Try again');
  }
  const isOld = isWhole !== undefined;
  const end = isFinding ? line('', 'Looking in your mailbox…')
    : `${message ? `<p class="no-ai is-problem" role="status">${iconSvg('need', 14)}<span>${escapeHtml(message)}</span></p>` : ''}
       ${isWhole ? line('', 'Your mailbox has nothing else with these words.') : `${isOld && !message ? line('', 'There is more in your mailbox. Add a word to find it.') : ''}${!isOld || message ? `<button type="button" class="more" data-action="mail-find">Look for mail older than ${days} days</button>` : ''}`}`;
  return `
    ${items.length ? `<div class="item-list is-plain">${renderListRows(state, 'mail-found', items, item => renderMailLine(state, item, placeName(state, item)))}</div>` : isAnswered && !isFinding ? isFavouriteSendersOnly(state) ? renderFavouritesEmpty('mail', 'No mail from your favourite senders has these words.', { isSearch: true }) : line('', isWhole ? 'No mail with these words.' : `No mail with these words in the last ${days} days.`) : ''}
    ${hasMore ? `<button type="button" class="more" data-action="mail-more" data-id="${escapeHtml(key)}" ${isLoading ? 'disabled' : ''}>${isLoading ? 'Loading…' : 'Show older mail'}</button>` : isAnswered && !(isWhole && !items.length) ? end : ''}`;
}

/** Where a result is, when that is not the inbox. */
export function placeName(state, { status, mail }) {
  if (status === 'later') return 'Later';
  if (mail.box === 'inbox') return status === 'done' ? 'Done' : '';
  const box = { archive: 'Archived', sent: 'Sent', drafts: 'Drafts', bin: 'Bin' }[mail.box];
  return box || state.mail.folders.find(({ account }) => account === mail.account)?.folders.find(({ path }) => path === mail.folder)?.name || '';
}

function renderFolderStatus(state, list) {
  if (!list || state.statusFilter !== 'folder') return '';
  const isChecking = list.refreshing || state.sectionRefresh?.mail?.busy;
  if (list.downloaded && Number.isFinite(list.checkedAt)) {
    const when = mailTime(list.checkedAt, new Date(), true);
    const meta = isChecking ? `Last checked ${when} · Checking…` : `Last checked ${when}`;
    return `<p class="folder-status" role="status"><span>${escapeHtml(meta)}</span><button type="button" class="text-btn" data-action="mail-folder-refresh" ${isChecking ? 'disabled' : ''}>Check now</button></p>`;
  }
  if (list.downloaded === false) {
    const label = isChecking || list.isLoading ? 'Downloading this folder…' : 'Not downloaded yet';
    const act = list.message ? 'Try again' : 'Check now';
    return `<p class="folder-status" role="status"><span>${escapeHtml(label)}</span>${isChecking || list.isLoading ? '' : `<button type="button" class="text-btn" data-action="mail-folder-refresh">${act}</button>`}</p>`;
  }
  return '';
}

function renderListed(state, items) {
  const key = listQuery(state);
  const list = key && state.mail.lists[key];
  const statusBar = renderFolderStatus(state, list);
  const problem = list?.message ? `<p class="no-ai is-problem" role="status">${iconSvg('need', 14)}<span>${escapeHtml(list.message)}</span></p>` : '';
  if (!items.length && !list?.hasMore) {
    if (state.statusFilter === 'folder' && list && list.downloaded === false) {
      const emptyState = list.refreshing || list.isLoading
        ? line('Downloading this folder…', 'Messages will show here shortly.')
        : line('Not downloaded yet', 'Press Check now to download this folder.');
      return `${statusBar}${problem}${emptyState}`;
    }
    if (state.statusFilter === 'folder' && list?.downloaded) {
      const checkedNote = Number.isFinite(list.checkedAt) ? `Last checked ${mailTime(list.checkedAt, new Date(), true)}.` : '';
      return `${statusBar}${problem}${line('This folder is empty', checkedNote)}`;
    }
    return `${statusBar}${problem}${key && (!list || list.isLoading) ? line('', 'Looking in your mailbox…') : problem ? '' : isFavouriteSendersOnly(state) ? renderNoFavourites() : line('', EMPTY[state.statusFilter])}`;
  }
  const none = !items.length && isFavouriteSendersOnly(state) ? renderNoFavourites() : '';
  const more = list?.hasMore ? `<button type="button" class="more" data-action="mail-more" data-id="${escapeHtml(key)}" ${list.isLoading ? 'disabled' : ''}>${list.isLoading ? 'Loading…' : 'Show older mail'}</button>` : '';
  return `${statusBar}${problem}${none || flat(state, items)}${more}`;
}
