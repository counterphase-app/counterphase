/**
 * Tracking side panel (Decision 6: Today, On the way, Bookings, Receipts, Returns, Delivered)
 * and Brief deliveries-due-today section.
 * A parcel's stage has a colour and always the word for it (status.js); everything else is neutral.
 */
import { escapeHtml, isSafeExternalHref } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { buildTrackingModel, trackingCardsForDisplay, trackingTodayCount } from '../mail/trackingRoute.js';
import { parcelLook } from './status.js';
import { TRACKING_WORDS } from './words.js';

export function trackSiteLabel(url) {
  if (!isSafeExternalHref(url)) return '';
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

const RECEIPTS_PAGE = 25;

/** Mail IDs currently represented as parcels so Brief does not repeat them in "In your day". */
export function parcelShownIds(state) {
  const cards = trackingCardsForDisplay(state, state.server?.tracking?.cards);
  const ids = new Set();
  for (const card of cards) {
    const t = card?.tracker;
    if (!t) continue;
    if (t.msgId) ids.add(t.msgId);
    if (Array.isArray(t.msgIds)) {
      for (const id of t.msgIds) if (id) ids.add(id);
    }
  }
  return ids;
}

/** Today count for the Tracking panel tab (Today only, per Decision 6). */
export function renderTrackingDot(state, designed = false) {
  const today = trackingTodayCount(state);
  if (today <= 0) return '';
  const text = today > 99 ? '99+' : String(today);
  if (designed) {
    return `<i aria-hidden="true">${text}</i><span class="sr-only">, ${today} today</span>`;
  }
  return `<span class="tracking-tab-count num" aria-hidden="true">${text}</span><span class="sr-only">, ${today} today</span>`;
}

/** Full Tracking side panel body: Today, On the way, Bookings, Receipts (folded), Returns (folded), Delivered (folded). */
export function renderTrackingPanel(state) {
  const model = buildTrackingModel(state);
  const checking = state.server?.tracking?.checking || 0;
  const undo = state.tracking?.undo || null;
  const focused = Boolean(state.tracking?.focused);
  const tState = state.tracking || {};

  const receiptsOpen = Boolean(tState.receiptsOpen);
  const receiptsShown = tState.receiptsShown || RECEIPTS_PAGE;
  const returnsOpen = Boolean(tState.returnsOpen);
  const deliveredOpen = Boolean(tState.deliveredOpen);

  const receiptsCountLabel = model.receiptsThisMonth > 0
    ? `${model.receiptsThisMonth} this month`
    : String(model.receipts.length);

  const sections = [
    model.today.length ? renderSheetGroup(state, { id: 'today', title: TRACKING_WORDS.groups.today, countLabel: String(model.today.length), entries: model.today }) : '',
    model.onTheWay.length ? renderSheetGroup(state, { id: 'onTheWay', title: TRACKING_WORDS.groups.onTheWay, countLabel: String(model.onTheWay.length), entries: model.onTheWay }) : '',
    model.bookings.length ? renderSheetGroup(state, { id: 'bookings', title: TRACKING_WORDS.groups.bookings, countLabel: String(model.bookings.length), entries: model.bookings }) : '',
    model.receipts.length ? renderFoldGroup(state, {
      id: 'receipts',
      title: TRACKING_WORDS.groups.receipts,
      countLabel: receiptsCountLabel,
      action: 'tracking-toggle-receipts',
      open: receiptsOpen,
      entries: model.receipts.slice(0, receiptsShown),
      remaining: Math.max(0, model.receipts.length - receiptsShown),
      moreAction: 'tracking-more-receipts',
    }) : '',
    model.returns.length ? renderFoldGroup(state, {
      id: 'returns',
      title: TRACKING_WORDS.groups.returns,
      countLabel: String(model.returns.length),
      action: 'tracking-toggle-returns',
      open: returnsOpen,
      entries: model.returns,
    }) : '',
    model.delivered.length ? renderFoldGroup(state, {
      id: 'delivered',
      title: TRACKING_WORDS.groups.delivered,
      countLabel: String(model.delivered.length),
      action: 'tracking-toggle-delivered',
      open: deliveredOpen,
      entries: model.delivered,
      clearAction: deliveredOpen && model.delivered.some((e) => e.card) ? 'tracking-clear-delivered' : '',
    }) : '',
  ].filter(Boolean);

  return `
    <div class="tracking-panel pnb ${focused ? 'is-focused' : ''}" data-tracking-panel>
      <div class="tracking-list">
        ${sections.length ? sections.join('') : renderEmpty(checking)}
        ${sections.length && checking > 0 ? renderChecking(checking) : ''}
      </div>
      <p class="tn">${escapeHtml(TRACKING_WORDS.footNote)}</p>
      ${focused ? renderKeyHints() : ''}
      ${undo ? renderUndoBar(undo) : ''}
    </div>`;
}

function renderEmpty(checking) {
  return `
    <div class="tracking-empty" data-tracking-empty>
      <span class="tracking-empty-icon">${iconSvg('parcel', 22)}</span>
      <p class="tracking-empty-title">${escapeHtml(TRACKING_WORDS.emptyHeading)}</p>
      <p class="tracking-empty-body">${escapeHtml(TRACKING_WORDS.emptyBody)}</p>
      ${checking > 0 ? renderChecking(checking) : ''}
    </div>`;
}

function renderChecking(count) {
  return `
    <p class="tracking-checking" role="status" title="${escapeHtml(TRACKING_WORDS.checkingHelp)}">
      ${iconSvg('sparkle', 12)}
      <span>${escapeHtml(TRACKING_WORDS.checkingLine(count))}</span>
    </p>`;
}

function renderSheetGroup(state, { id, title, countLabel, entries }) {
  const help = TRACKING_WORDS.groupHelp[id] || '';
  return `
    <section class="tracking-group is-${escapeHtml(id)}" data-tracking-group="${escapeHtml(id)}">
      <div class="tr-grp" title="${escapeHtml(help)}">
        <span>${escapeHtml(title)}</span>
        <span class="tr-grp-count num">${escapeHtml(countLabel)}</span>
      </div>
      <div class="tcard">${entries.map((entry) => renderEntry(state, entry)).join('')}</div>
    </section>`;
}

function renderFoldGroup(state, { id, title, countLabel, action, open, entries, remaining = 0, moreAction = '', clearAction = '' }) {
  const help = TRACKING_WORDS.groupHelp[id] || '';
  const showMoreCount = Math.min(RECEIPTS_PAGE, remaining);
  return `
    <section class="tracking-group is-${escapeHtml(id)}${open ? ' is-open' : ''}" data-tracking-group="${escapeHtml(id)}">
      <div class="tr-grp" title="${escapeHtml(help)}">
        <span>${escapeHtml(title)}</span>
        <span class="tr-grp-count num">${escapeHtml(countLabel)}</span>
        ${clearAction ? `<button type="button" class="b t sm tracking-clear-btn" data-action="${clearAction}" aria-label="${escapeHtml(TRACKING_WORDS.clearDeliveredLabel)}" title="${escapeHtml(TRACKING_WORDS.clearDeliveredHelp)}">${escapeHtml(TRACKING_WORDS.clearDelivered)}</button>` : ''}
        <button type="button" class="b t sm push" data-action="${action}" aria-expanded="${open}">${escapeHtml(open ? TRACKING_WORDS.hideGroupAction : TRACKING_WORDS.showAction)}</button>
      </div>
      ${open ? `<div class="tcard">
        ${entries.map((entry) => renderEntry(state, entry)).join('')}
        ${remaining > 0 && moreAction ? `<button type="button" class="tr1-more" data-action="${moreAction}">Show ${showMoreCount} more</button>` : ''}
      </div>` : ''}
    </section>`;
}

function renderEntry(state, entry) {
  const card = entry.card;
  const idAttr = escapeHtml(entry.id);
  const selected = Boolean(state.tracking?.focused && state.tracking?.selection === entry.id);
  const renaming = Boolean(card && state.tracking?.renamingKey === card.id);
  const isCopied = Boolean(entry.pickupCode && state.tracking?.copiedPickup === entry.id);
  const deliveredClass = entry.group === 'delivered' ? ' is-delivered' : '';
  const selectedClass = selected ? ' is-selected' : '';
  const look = parcelLook(entry);
  const isSaid = (words) => entry.subtitle.toLowerCase().includes(words.toLowerCase());
  const ariaLabel = [entry.title, entry.subtitle, ...(look ? [look.word, look.day].filter((words) => words && !isSaid(words)) : [])].filter(Boolean).join(', ');

  const trackHref = entry.trackURL && isSafeExternalHref(entry.trackURL) ? entry.trackURL : '';
  const trackSite = trackHref ? trackSiteLabel(trackHref) : '';

  return `
    <div class="tr1-wrap${deliveredClass}${selectedClass}" data-tracking-card="${idAttr}" data-tracking-kind="${escapeHtml(entry.kind)}">
      <div class="tr1">
        <button type="button" class="tr1-open tracking-card-main" data-action="tracking-open-mail" data-id="${idAttr}" aria-label="${escapeHtml(ariaLabel)}">
          <span class="ti${look ? ` is-${look.tone}` : ''}" aria-hidden="true">${iconSvg(look?.tone === 'arrived' ? 'check' : entry.icon, 17)}</span>
          ${look ? renderParcelBody(entry, look) : `<span class="tr1-body">
            <b dir="auto">${escapeHtml(entry.title)}</b>
            <span dir="auto">${escapeHtml(entry.subtitle)}</span>
          </span>`}
        </button>
        ${entry.pickupCode ? `<span class="pc1" data-secret><em>${escapeHtml(entry.pickupCode)}</em><button type="button" data-action="tracking-copy-code" data-id="${idAttr}" data-code="${escapeHtml(entry.pickupCode)}" aria-label="${escapeHtml(isCopied ? TRACKING_WORDS.copiedPickupCode : TRACKING_WORDS.copyPickupCode)}" title="${escapeHtml(isCopied ? TRACKING_WORDS.copiedPickupCode : TRACKING_WORDS.copyPickupCode)}">${iconSvg(isCopied ? 'check' : 'copy', 15)}</button></span>` : ''}
        ${card ? `<button type="button" class="tracking-act-btn" data-action="tracking-more" data-id="${idAttr}" aria-haspopup="menu" aria-label="${escapeHtml(TRACKING_WORDS.moreLabel)}" title="${escapeHtml(TRACKING_WORDS.moreHelp)}">${iconSvg('dots', 14)}</button>` : ''}
      </div>
      ${trackHref && entry.group !== 'delivered' ? `<div class="tracking-track-row"><a class="tracking-track-link" data-open-browser href="${escapeHtml(trackHref)}" target="_blank" rel="noopener noreferrer">${iconSvg('external', 12)}<span>${escapeHtml(TRACKING_WORDS.trackOnSite(trackSite))}</span></a></div>` : ''}
      ${renaming ? renderRenameForm(card) : ''}
      ${entry.probablyDelivered
        ? renderNotArrivedBar(entry)
        : entry.needsChoice && !card?.delivered
          ? renderDeliveryChoiceBar(entry)
          : (card && entry.askArrived ? renderLateFailsafeBar(card) : '')}
    </div>`;
}

/** Title and status on one line, the seller under it, then the steps. Narrow, the status stands before the seller instead. */
function renderParcelBody(entry, { tone, word, day, detail, steps }) {
  const now = steps?.findLast(({ done }) => done);
  return `<span class="tr1-body is-parcel"><span class="tr1-lines is-${tone}">
            <b dir="auto">${escapeHtml(entry.title)}</b>
            <span class="tr1-sub" dir="auto">${escapeHtml(detail)}</span>
            <span class="tr1-state"><em class="tr1-pill">${tone === 'arrived' && !entry.probablyDelivered ? iconSvg('check', 12) : ''}${escapeHtml(word)}</em>${day ? `<strong class="tr1-day">${escapeHtml(day)}</strong>` : ''}</span>
            ${steps ? `<span class="tr1-steps" title="${escapeHtml(`${now.label}, step ${steps.indexOf(now) + 1} of 4`)}">${steps.map(({ label, done, isNow }) => `<i data-step="${escapeHtml(label)}"${done ? ' data-done' : ''}${isNow ? ' data-now' : ''}></i>`).join('')}</span>` : ''}
          </span></span>`;
}

/** Probably delivered bar (inside folded Delivered): lets the person confirm it, or bring it back to On the way. */
function renderNotArrivedBar(entry) {
  const idAttr = escapeHtml(entry.id);
  return `
    <div class="tracking-late-bar tracking-not-arrived-bar" data-tracking-not-arrived-bar="${idAttr}">
      <span class="tracking-late-ask">${escapeHtml(TRACKING_WORDS.probablyDelivered)}</span>
      <div class="tracking-late-acts">
        <button type="button" class="btn tracking-mark-delivered" data-action="tracking-received" data-id="${idAttr}" title="${escapeHtml(TRACKING_WORDS.markDeliveredHelp)}">
          <span>${escapeHtml(TRACKING_WORDS.markDelivered)}</span>
        </button>
        <button type="button" class="btn tracking-not-arrived" data-action="tracking-not-arrived" data-id="${idAttr}" title="${escapeHtml(TRACKING_WORDS.notArrivedHelp)}">
          <span>${escapeHtml(TRACKING_WORDS.notArrived)}</span>
        </button>
      </div>
    </div>`;
}

/** Delivery-choice action bar: opens the mail so the person can choose a new delivery option. */
function renderDeliveryChoiceBar(entry) {
  const idAttr = escapeHtml(entry.id);
  return `
    <div class="tracking-late-bar tracking-choice-bar" data-tracking-choice-bar="${idAttr}">
      <span class="tracking-late-ask">${escapeHtml(TRACKING_WORDS.choicePrompt)}</span>
      <div class="tracking-late-acts">
        <button type="button" class="btn tracking-mark-delivered" data-action="tracking-open-mail" data-id="${idAttr}" title="${escapeHtml(TRACKING_WORDS.choiceActionHelp)}">
          <span>${escapeHtml(TRACKING_WORDS.choiceAction)}</span>
        </button>
      </div>
    </div>`;
}

/** Late failsafe bar: "Did this arrive? [Mark delivered] [Hide]". */
function renderLateFailsafeBar(card) {
  const idAttr = escapeHtml(card.id);
  return `
    <div class="tracking-late-bar" data-tracking-late-bar="${idAttr}">
      <span class="tracking-late-ask">${escapeHtml(TRACKING_WORDS.latePrompt)}</span>
      <div class="tracking-late-acts">
        <button type="button" class="btn tracking-mark-delivered" data-action="tracking-received" data-id="${idAttr}" title="${escapeHtml(TRACKING_WORDS.markDeliveredHelp)}">
          <span>${escapeHtml(TRACKING_WORDS.markDelivered)}</span>
        </button>
        <button type="button" class="tracking-late-hide" data-action="tracking-hide" data-id="${idAttr}" title="${escapeHtml(TRACKING_WORDS.hideHelp)}">${escapeHtml(TRACKING_WORDS.hideAction)}</button>
      </div>
    </div>`;
}

function renderRenameForm(card) {
  const idAttr = escapeHtml(card.id);
  return `
    <form id="tracking-rename-form" class="tracking-rename-form" data-id="${idAttr}">
      ${withMic(`<input type="text" id="tracking-rename-input" name="name" maxlength="80" value="${escapeHtml(card.title)}" placeholder="${escapeHtml(TRACKING_WORDS.renamePlaceholder)}" aria-label="${escapeHtml(TRACKING_WORDS.renamePlaceholder)}" autocomplete="off">`, { ai: false })}
      <button type="submit" class="btn is-first">${escapeHtml(TRACKING_WORDS.renameSave)}</button>
      <button type="button" class="btn" data-action="tracking-cancel-rename">${escapeHtml(TRACKING_WORDS.renameCancel)}</button>
    </form>`;
}

function renderUndoBar(undo) {
  return `
    <div class="tracking-undo" role="status" data-tracking-undo>
      <span class="tracking-undo-label">${escapeHtml(undo.label)}</span>
      <button type="button" class="tracking-undo-btn" data-action="tracking-undo" data-id="${escapeHtml(undo.id || '')}" title="${escapeHtml(TRACKING_WORDS.undoHelp)}">${escapeHtml(TRACKING_WORDS.undoAction)}</button>
      <button type="button" class="tracking-undo-close" data-action="tracking-dismiss-undo" aria-label="${escapeHtml(TRACKING_WORDS.dismissUndo)}" title="${escapeHtml(TRACKING_WORDS.dismissUndo)}">${iconSvg('close', 11)}</button>
    </div>`;
}

function renderKeyHints() {
  return `
    <div class="tracking-keyhints" aria-hidden="true">
      <span><kbd>↑↓</kbd> ${escapeHtml(TRACKING_WORDS.keyHintMove)}</span>
      <span><kbd>↩</kbd> ${escapeHtml(TRACKING_WORDS.keyHintOpen)}</span>
      <span><kbd>esc</kbd> ${escapeHtml(TRACKING_WORDS.keyHintLeave)}</span>
    </div>`;
}

/** Carrier · status · expected day for a Brief delivery row. Display-only, reuses approved wording. */
function renderBriefDeliveryMeta(card) {
  const tracker = card.tracker || {};
  const parts = [];
  if (tracker.carrier) parts.push(`<span class="brief-delivery-sub">${escapeHtml(tracker.carrier)}</span>`);
  if (tracker.status) parts.push(`<span class="brief-delivery-sub">${escapeHtml(tracker.status)}</span>`);
  if (card.etaPhrase) parts.push(`<span class="tracking-eta is-emphasis">${card.late ? iconSvg('clock', 12) : ''}<span>${escapeHtml(card.etaPhrase)}</span></span>`);
  return parts.join('<span class="brief-delivery-sep" aria-hidden="true">·</span>');
}

/**
 * Deliveries due today in the Brief.
 * Neutral card surface, dim section icon and "Tracking ›" header link, whole row opens Tracking panel
 * with a dim chevron, status carried in ink-medium (no coloured pills or borders).
 */
export function renderBriefDeliveries(state, renderPartHead) {
  const cards = state.server?.tracking?.dueToday;
  if (!cards?.length) return '';
  const dueToday = trackingCardsForDisplay(state, cards);
  if (!dueToday.length) return '';

  return `
    <section class="brief-part brief-deliveries" aria-labelledby="part-deliveries" data-brief-deliveries>
      ${renderPartHead({
        id: 'deliveries',
        title: TRACKING_WORDS.briefHeading,
        icon: 'parcel',
        tone: 'saved',
        dimIcon: true,
        panelLink: { label: TRACKING_WORDS.briefAllLink, action: 'tracking-open-panel' },
      })}
      <div class="day-rows brief-deliveries-list">
        ${dueToday.map((card) => {
          const idAttr = escapeHtml(card.id);
          return `
            <div class="brief-delivery-row" data-brief-parcel="${idAttr}" data-msg-id="${escapeHtml(card.tracker?.msgId || '')}">
              <button type="button" class="brief-delivery-open" data-action="tracking-open-panel" data-id="${idAttr}" title="${escapeHtml(TRACKING_WORDS.briefOpenMailHelp)}">
                <span class="tracking-initial" aria-hidden="true">${escapeHtml(card.initial)}</span>
                <span class="brief-delivery-copy">
                  <strong class="brief-delivery-title">${escapeHtml(card.title)}</strong>
                  <span class="brief-delivery-meta">${renderBriefDeliveryMeta(card)}</span>
                </span>
                <span class="brief-delivery-chevron" aria-hidden="true">${iconSvg('forward', 14)}</span>
              </button>
            </div>`;
        }).join('')}
      </div>
    </section>`;
}
