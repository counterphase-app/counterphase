import { renderTime } from '../../shared/itemTime.js';
import { markedOverview } from '../../shared/aiMark.js';
import { renderStoryCopies } from '../../shared/storyCopies.js';
import { bookingFacts, parcelFacts } from './designFacts.js';
import { renderPersonMailContent, renderAlertMailRowContent, renderParcelMailRowContent, renderMoneyMailRowContent, renderMailNewsletterCardContent } from '../../design/mail.js';
import { isNoReply } from './kinds.js';
import { instantChip } from './instant.js';
import { renderQuickReplies, replyMic } from './replyBar.js';
import { trackingLabelOf } from './trackingRoute.js';
import { mailImportance } from '../../shared/importance.js';
import { canDragMail } from './drag.js';
import { mailKind, mailFact, mailPreview, mailSubject, newsletterEdition, replySubject, withoutGreeting } from './kinds.js';
import { escapeHtml } from '../../shared/html.js';
import { isAddedToday } from '../brief/page.js';
import { iconSvg } from '../../shared/icons.js';
import { renderLock, whyOf } from '../../shared/parts.js';
import { shortcutLabelOf } from '../../shared/shortcuts.js';
import { doneLabel } from './commands.js';
import { laterLabel } from './laterTimes.js';
import { mailSenderKey } from './list.js';
import { senderName } from './views.js';
import { isForAgent } from './voice.js';
import { canSelectMail, isActiveInboxMail } from './selection.js';
import { deadlineWords } from '../../shared/deadlineWords.js';
import { renderAccountMark, tileClass } from '../../shared/identity.js';
import { renderNoteMark } from '../saved/itemNotes.js';
import { initialsOf } from '../../shared/initials.js';

const deadlineFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

const isSelected = (state, item) => state.selectedItem?.id === item.id;

/** Who is asked for something, and by when, in amber. Nothing about a private mail. */
export const askOf = (item) => (item.private || item.localLabel?.localOnly || item.lowered ? '' : item.mail?.ask || '');
const isLifted = (item) => item.status === 'active' && mailImportance(item).tier === 'first';

/** Carrier · status · expected day (· delivery window · pickup code) for an active parcel. Display-only. */
const parcelMeta = (item) => {
  const parcel = item.activeParcel;
  if (!parcel) return '';
  return [parcel.carrier, parcel.status, parcel.expectedDay, parcel.deliveryWindow, parcel.pickupCode].filter(Boolean).join(' · ');
};
const renderParcel = (item) => {
  const meta = parcelMeta(item);
  return meta ? `<span class="item-parcel" data-active-parcel>${iconSvg('parcel', 12)}<span>${escapeHtml(meta)}</span></span>` : '';
};

const LABEL_DISPLAY = Object.freeze({ work: 'Work', family: 'Family', money: 'Money', health: 'Health' });
const labelBadge = (item) => {
  const name = LABEL_DISPLAY[item.localLabel?.label];
  if (!name) return '';
  const isLocalOnly = Boolean(item.private || item.localLabel?.localOnly);
  return `<span class="item-label${isLocalOnly ? ' is-local-only' : ''}"${isLocalOnly ? ' data-closed' : ''}>${name}</span>`;
};

const favouriteMark = (item) => item.personFavourite
  ? `<span class="item-star" title="Favourite">${iconSvg('starFill', 12)}<span class="sr-only">Favourite</span></span>` : '';

/** An account without an agent says so once, above its list. */
const marks = (item) => `
  ${labelBadge(item)}
  ${favouriteMark(item)}
  ${item.mail?.repeatCount > 1 ? `<span class="mail-count" title="${item.mail.repeatCount} similar messages">${item.mail.repeatCount}<span class="sr-only"> similar messages</span></span>` : ''}
  ${item.mail?.count > 1 ? `<span class="mail-count" title="${item.mail.count} messages">${item.mail.count}<span class="sr-only"> messages</span></span>` : ''}
  ${item.mail?.hasFiles ? `<span class="item-mark is-file" title="Has files">${iconSvg('paperclip', 13)}<span class="sr-only">Has files</span></span>` : ''}
  ${item.saved ? `<span class="item-mark" title="Saved">${iconSvg('savedFill', 13)}<span class="sr-only">Saved</span></span>` : ''}
  ${renderNoteMark(item)}
  ${item.pinned ? `<span class="item-mark is-pin" title="Pinned">${iconSvg('pin', 13)}<span class="sr-only">Pinned</span></span>` : isAddedToday(item) ? `<span class="item-mark is-brief-today" title="In today’s Brief">${iconSvg('addBrief', 13)}<span class="sr-only">In today’s Brief</span></span>` : ''}
  ${item.private?.by === 'account' ? '' : renderLock(item)}`;

const WRITING = { draft: 'Draft', refused: 'Not sent', unsure: 'Send unconfirmed', waiting: 'On its way', queued: 'Outbox', sending: 'On its way', sent: '' };
/** An answer that is being written, and how far a mail of the person's own is. */
const draftMark = (state, { id, mail }) => {
  // What is written in this window shows at once, before the next reading of the list.
  const here = state.mail?.drafts?.[state.mail.details?.[id]?.answer]?.draft;
  const words = mail?.writing ? WRITING[mail.writing] : mail?.hasDraft || (here && !here.isFresh) ? 'Draft' : '';
  return words ? `<span class="item-draft">${words}</span>` : '';
};

function rowHeading(state, item, place = '', alertCount = 0, isSheet = false) {
  const time = item.status === 'later' && item.mail?.until
    ? `<span class="item-time is-back">Back ${escapeHtml(laterLabel(item.mail.until))}</span>`
    : renderTime(item.publishedAt, { className: 'item-time' });
  return `<span class="item-top">
    <span class="mail-identity">${isSheet ? renderSenderMark(item) : ''}<strong class="item-author">${escapeHtml(senderName(item))}</strong>${alertCount > 1 ? `<span class="mail-alert-count">${alertCount} alerts</span>` : ''}${draftMark(state, item)}${place ? `<span class="item-place">${escapeHtml(place)}</span>` : ''}${marks(item)}</span>
    ${isSheet ? '' : time}</span>`;
}

export function renderSenderMark(item, designed = false) {
  const sender = mailSenderKey(item);
  const name = senderName(item).trim();
  const label = name.toLowerCase() === sender && sender.includes('@') ? name.split('@')[0] : name;
  const letters = initialsOf(label);
  const kind = mailKind(item);
  const badge = { alert: ['need', 'Alert'], delivery: ['parcel', 'Delivery'], receipt: ['receipt', 'Receipt or bill'] }[kind];
  const mark = letters ? escapeHtml(letters) : iconSvg('mail', 14);

  if (designed === true) {
    const avatar = item.extra?.avatar;
    const picture = avatar || item.picture;
    // The sender's address chooses the tile, so one sender keeps one colour. People are round, senders of bulk mail square.
    const face = `lgo mail-design-sender ${tileClass(sender)}${kind === 'person' ? ' round' : ''}`;
    return picture && !item.private && !item.localLabel?.localOnly
      ? `<span class="${face}" data-picture="${escapeHtml(item.id)}" data-size="small"${avatar ? ' data-part="avatar"' : ''} data-key="mail-face-${escapeHtml(item.id)}" data-kept aria-hidden="true">${mark}</span>`
      : `<span class="${face}" aria-hidden="true">${mark}</span>`;
  }

  // The sender address keeps the colour consistent across names and accounts.
  let hash = 2166136261;
  for (const character of sender) hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
  return `<span class="mail-sender-mark" data-tone="${(hash >>> 0) % 6}"${badge ? ` data-kind="${kind}" role="img" aria-label="${badge[1]}"` : ' aria-hidden="true"'}>${mark}${badge ? `<span class="mail-kind-badge">${badge[0] === 'receipt' ? '£' : iconSvg(badge[0], 10)}</span>` : ''}</span>`;
}

const row = (state, item, name, inner, designed = false, hasTracking = false) => {
  const id = escapeHtml(item.id);
  const canSelect = canSelectMail(state) && isActiveInboxMail(item);
  const hasCheck = canSelect && state.mailSelection;
  const checked = Boolean(hasCheck && state.mailSelection.ids.has(item.id));
  const hasSenderMark = (item.mail?.box || 'inbox') === 'inbox';
  const content = designed || name === 'is-newsletter-sheet' ? inner : hasSenderMark ? `${renderSenderMark(item)}<span class="mail-row-content">${inner}</span>` : inner;
  const classes = ['item-card', name, designed, designed && isSelected(state, item) && 'on', !designed && hasSenderMark && name !== 'is-newsletter-sheet' && 'has-mail-sender', item.read && 'is-read', isLifted(item) && name === 'is-card' && 'is-lifted', isSelected(state, item) && 'is-selected'].filter(Boolean).join(' ');
  const instant = instantChip(state, item);
  return `
    <article class="${classes}${hasCheck ? ' has-mail-selection' : ''}${checked ? ' is-mail-checked' : ''}" id="item-${id}" data-id="${id}" data-key="${id}"${canDragMail(state, item) ? ' draggable="true"' : ''}>
      ${hasCheck ? `<button type="button" class="mail-select-row" role="checkbox" aria-checked="${checked}" aria-label="Select ${escapeHtml(item.title)}" data-action="mail-select-row" data-id="${id}"><span aria-hidden="true">${checked ? iconSvg('check', 13) : ''}</span></button>` : ''}
      <button type="button" class="${designed ? 'open' : 'item'}" data-action="select-item" data-id="${id}"${canSelect ? ' data-mail-selectable' : ''} aria-current="${isSelected(state, item)}">${content}</button>
      ${instant ? `<div class="mail-instant">${instant}</div>` : ''}
      ${renderStoryCopies(item)}
      ${renderMailTray(state, item, hasTracking)}
      ${!hasCheck && !state.isReadOnly && name === 'is-card' && !isNoReply(item, state.mail?.details?.[item.id]) && mailImportance(item).tier === 'first' ? `<div class="mail-card-replies">${renderQuickReplies(state, item)}${replyMic(item.id)}</div>` : ''}
    </article>`;
};

const overviewOf = (state, item) => isForAgent(state, item) ? item.overview || item.mail.line : '';
const summaryOf = (state, item) => overviewOf(state, item) || (isForAgent(state, item) && item.mail.summary?.text);
/** For a place with the AI mark: a real summary only. The sorting line never takes that name; the mail's own words show. */
const markedSummaryOf = (state, item) => (isForAgent(state, item) && (item.overview || item.mail.summary?.text)) || '';

function renderInboxReason(state, item, { ask, summary, priority } = {}) {
  let why;
  if (priority && item.sectionChoice === 'matters') why = 'You moved this to Needs you.';
  else if (priority && item.pinned) why = 'You pinned this conversation.';
  else if (!item.lowered && isForAgent(state, item)) why = whyOf(state, item);
  if (!why || [ask, summary, item.title, item.gist].includes(why)) return '';
  return `<span class="mail-row-reason"><span class="sr-only">Why it’s here. </span>${escapeHtml(why)}</span>`;
}

/** The mail's own words that the sorter's choice rests on (sort-prompt.mjs `evidence`), unless already shown. */
const evidenceOf = (item, shown = []) => {
  const words = item.private || item.localLabel?.localOnly || item.lowered ? '' : item.mail?.evidence || '';
  return words && !shown.some((text) => text && String(text).includes(words)) ? words : '';
};

/** Mail from an account with the agent: who, what, and what is asked. */
export function renderMailCard(state, item, group) {
  if (state.isServerMode && state.section === 'mail') {
    const { question, deadline, tier } = mailImportance(item);
    if (tier !== 'first' || isNoReply(item, state.mail?.details?.[item.id])) return renderDesignedRow(state, item, { ...group, inGroups: true });
    const overview = markedSummaryOf(state, item);
    return row(state, item, 'is-card', `
      <span class="pch">${renderSenderMark(item, true)}<span style="flex: 1 1 0%; min-width: 0px;">${renderAccountMark(state, item)}<b style="display: block; font-weight: 600; font-size: 16px;">${escapeHtml(senderName(item))}${item.mail?.repeatCount > 1 ? ` <span class="mail-count" title="${item.mail.repeatCount} similar messages">${item.mail.repeatCount}</span>` : ''}</b>${favouriteMark(item)}${renderNoteMark(item)}<span class="sm mute">${[escapeHtml(item.title), renderTime(item.publishedAt)].filter(Boolean).join(', ')}</span> ${draftMark(state, item)}</span></span>
      <span class="mq">${escapeHtml(question || replySubject(item))}</span>
      ${overview && overview !== question ? markedOverview(overview) : ''}
      ${evidenceOf(item, [question, overview]) ? `<q class="mail-evidence" dir="auto"><span class="sr-only">In the mail: </span>${escapeHtml(evidenceOf(item, [question, overview]))}</q>` : ''}
      ${deadline ? `<time class="due" datetime="${new Date(deadline.at).toISOString()}">${escapeHtml(deadlineWords(deadline.at))}</time>` : ''}
    `, 'pc ml it');
  }
  const priority = group?.id === 'matters';
  const canReply = priority && isForAgent(state, item) && !item.mail.isAnswered && !item.lowered;
  const importance = canReply ? mailImportance(item) : null;
  const ask = importance?.question;
  const deadline = importance?.deadline;
  const summary = summaryOf(state, item);
  const text = mailPreview(item, summary || (!ask && item.gist));
  const next = Boolean(ask);
  return row(state, item, 'is-card', `
    ${rowHeading(state, item)}
    <span class="item-title">${item.read ? '' : '<span class="sr-only">Unread. </span>'}${escapeHtml(mailSubject(item))}</span>
    ${ask ? `<span class="mail-row-request"><span class="sr-only">Request. </span>${escapeHtml(ask)}</span>` : ''}
    ${deadline ? `<time class="mail-card-deadline" datetime="${new Date(deadline.at).toISOString()}" title="${escapeHtml(deadline.passage)}">Due ${escapeHtml(deadlineFormat.format(deadline.at))}</time>` : ''}
    ${text && text !== ask ? `<span class="item-gist${summary ? ' mail-row-summary' : ''}">${escapeHtml(text)}</span>` : ''}
    ${priority ? renderInboxReason(state, item, { ask, summary, priority }) : ''}
    ${next ? `<span class="mail-row-next">${state.isReadOnly ? 'Read request' : 'Open to reply'}</span>` : ''}
    ${renderParcel(item)}`);
}

/** Compact 1–2 line row for Still relevant, Worth reading, Earlier and Held back (matching Mac MailFeed compact rows). */
export function renderMailCompact(state, item, group = {}) {
  if (state.isServerMode && state.section === 'mail') return renderDesignedRow(state, item, { ...group, inGroups: true });
  const summary = group.showWhy === false ? '' : summaryOf(state, item);
  const kind = mailKind(item);
  const text = group.showWhy === false ? '' : summary || mailPreview(item);
  const fact = mailFact(item);
  if (kind === 'newsletter' && group.editionCount && state.mail?.presentation === 'cards') {
    const edition = group.editionCount > 1 ? `${group.editionCount} editions${new Date(item.publishedAt).toDateString() === new Date().toDateString() ? ' today' : ''}` : newsletterEdition(item);
    return row(state, item, 'is-newsletter-sheet', `
      ${rowHeading(state, item, '', 0, true)}
      <span class="item-title" dir="auto">${escapeHtml(mailSubject(item))}</span>
      <span class="sheet-meta"><span>${escapeHtml(edition)}</span>${renderTime(item.publishedAt)}</span>`);
  }

  return row(state, item, 'is-compact', `
    ${rowHeading(state, item, '', group.alertCount)}
    <span class="item-title">${item.read ? '' : '<span class="sr-only">Unread. </span>'}${escapeHtml(mailSubject(item))}</span>
    ${text || fact ? `<span class="mail-one-line">
      ${text ? `<span class="item-gist" dir="auto">${escapeHtml(text)}</span>` : ''}
      ${fact ? `<strong class="mail-one-fact">${escapeHtml(kind === 'delivery' ? item.mail?.deliveryWindow || item.activeParcel?.deliveryWindow || fact : fact)}</strong>` : ''}
    </span>` : ''}`);
}

/** Every other list: who, what and the first words. */
/** @param {string} [place]   Where it is, in a list of results from everywhere */
function renderDesignedRow(state, item, group = {}) {
  const kind = mailKind(item);
  // Cards in the inbox's groups: every row is a card, in every group (Test 7, B1). Lists of results stay rows.
  const asCard = Boolean(group.inGroups) && state.mail?.presentation === 'cards';
  // Not 'is-card' itself: only the first three verified reply cards are lifted and carry quick replies.
  const put = (inner, classes) => row(state, item, asCard ? 'is-row-card' : 'is-compact', inner, asCard ? `is-card pc ml it mail-row-card ${classes.replace(/\b(?:urow|it)\b/g, '').replace(/\s+/g, ' ').trim()}` : classes, group.hasTracking);
  const mark = renderSenderMark(item, true);
  const sender = senderName(item);
  const subject = item.title;
  const age = item.status === 'later' && item.mail?.until ? `Back ${laterLabel(item.mail.until)}` : item.publishedAt;
  const indicators = draftMark(state, item) + marks(item)
    + (group.place ? `<span class="item-place">${escapeHtml(group.place)}</span>` : '');
  // Line 3 is what Counterphase wrote, with its mark. Without it, the sender's own first line in quotes: never both.
  const overview = markedSummaryOf(state, item);
  const props = { mark, sender, subject, age, indicators, overview, account: renderAccountMark(state, item) };
  const preview = overview ? '' : withoutGreeting(mailPreview(item));
  const parcel = parcelFacts(item);
  const booking = bookingFacts(item);
  const bookingLine = booking ? [booking.place, booking.timing].filter(Boolean).join(' · ') : '';
  // In List view a newsletter is the same row as every other mail; in Cards view it keeps its sheet.
  if (kind === 'newsletter' && group.editionCount && (state.mail?.presentation || 'list') === 'list') return put(
    renderPersonMailContent({ ...props, detail: newsletterEdition(item), quote: preview }), 'it mty t-news urow');
  if (kind === 'newsletter' && group.editionCount) return row(state, item, 'is-newsletter-sheet',
    renderMailNewsletterCardContent({ ...props, publisher: sender, edition: newsletterEdition(item), preview }), 'nlc it');
  if (kind === 'delivery' || parcel) return put(
    renderParcelMailRowContent({ ...props, detail: parcel?.status || preview, label2: parcel?.status === 'Ready to collect' && parcel.deadline ? `by ${parcel.shortDeadline || parcel.deadline}` : parcel?.deadline }), 'it mty t-parcel urow');
  if (kind === 'receipt') return put(
    renderMoneyMailRowContent({ ...props, label2: mailFact(item, item.body) || preview }), 'it mty t-money urow');
  if (kind === 'alert' && !booking) return put(
    renderAlertMailRowContent({ ...props, timing: preview, alertCount: group.alertCount > 1 ? `${group.alertCount} alerts` : '' }), 'it mty t-alert urow');
  return put(renderPersonMailContent({ ...props, detail: bookingLine, quote: bookingLine ? '' : preview }), 'it mty t-person urow');
}

export function renderMailLine(state, item, place = '') {
  if (state.isServerMode && state.section === 'mail') return renderDesignedRow(state, item, { place });
  return row(state, item, 'is-line', `
    ${rowHeading(state, item, place)}
    <span class="item-title">${item.read ? '' : '<span class="sr-only">Unread. </span>'}${escapeHtml(mailSubject(item))}</span>
    <span class="item-gist">${escapeHtml(summaryOf(state, item) || mailPreview(item))}</span>
    ${renderParcel(item)}`);
}

function renderMailTray(state, item, hasTracking = false) {
  const box = item.mail?.box || 'inbox';
  if (state.isReadOnly || box === 'sent' || box === 'drafts') return '';
  const isBack = item.status === 'done' || box !== 'inbox';
  const isHere = (state.items || []).some((one) => one.id === item.id);
  const isSaved = Boolean(item.saved) || Boolean(state.server?.mail?.readLater?.some((one) => one.id === item.id));
  const showFeel = box === 'inbox' && isHere;
  const id = escapeHtml(item.id);
  const act = (action, icon, label, isOn, key) =>
    `<button type="button" class="tray-btn is-${action}${['more', 'less'].includes(action) ? ' qa-wish' : ''} ${isOn ? 'is-on' : ''}" data-action="${action}" data-id="${id}"${['pin', 'more', 'less', 'save'].includes(action) ? ` aria-pressed="${Boolean(isOn)}"` : ''} title="${label} (${escapeHtml(key)})">${iconSvg(icon, 16)}<span>${label}</span></button>`;
  return `
    <div class="tray" role="group" aria-label="Actions for ${escapeHtml(item.title)}">
      ${item.hiddenBy ? `<button type="button" class="tray-btn" data-action="show-hidden" data-id="${id}" title="Show this one">${iconSvg('eye', 16)}<span>Show</span></button>` : showFeel ? act('more', 'more', 'More', state.felt[item.id] === 'more', shortcutLabelOf(state.shortcuts, 'more')) + act('less', 'less', 'Less', state.felt[item.id] === 'less', shortcutLabelOf(state.shortcuts, 'less')) : ''}
      ${isHere ? act('pin', 'pin', item.pinned ? 'Unpin' : 'Pin', item.pinned, shortcutLabelOf(state.shortcuts, 'pin')) : ''}
      ${act('save', isSaved ? 'savedFill' : 'saved', isSaved ? 'Remove from Saved' : 'Save', isSaved, shortcutLabelOf(state.shortcuts, 'save'))}
      ${isBack ? '' : act('later', 'later', item.status === 'later' ? 'Not later' : 'Later', item.status === 'later', shortcutLabelOf(state.shortcuts, 'later'))}
      ${act('done', isBack ? 'undo' : 'archive', isBack ? 'Back to inbox' : doneLabel(state), false, shortcutLabelOf(state.shortcuts, 'done'))}
      ${hasTracking && trackingLabelOf(state, item) ? `<button type="button" class="tray-btn is-tracking" data-action="mail-show-tracking" data-id="${id}" title="Show in Tracking">${iconSvg('parcel', 16)}<span>Tracking</span></button>` : ''}
      ${isHere ? `<button type="button" class="tray-btn is-menu" data-action="open-menu" data-menu="item" data-id="${id}" aria-haspopup="menu" aria-label="More actions" title="More actions">${iconSvg('dots', 16)}<span>More</span></button>` : ''}
    </div>
    <button type="button" class="dots" data-action="open-tray" aria-label="Actions for ${escapeHtml(item.title)}">${iconSvg('dots', 18)}</button>`;
}
