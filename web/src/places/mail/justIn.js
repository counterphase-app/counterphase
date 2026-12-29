/**
 * Top strips of the Mail inbox (Decisions 6 & 7):
 *
 * Just in: an always-present one-line strip under the filter row showing the latest arrival and, when something
 * arrived since the person last looked, a "N new" pill. Pressing it opens up to 10 recent arrivals (last 24 hours,
 * newest first) over the list, each saying where it was filed. Priority order underneath never changes.
 *
 * Codes: one-time sign-in and verification codes, found by the server without a model (server/sign-in-codes.mjs), while
 * fresh. After 15 minutes, or once copied, the mail drops into Lower priority and never counts as needing attention.
 */
import { renderTime } from '../../shared/itemTime.js';
import { designSurface } from '../../design/production.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { closeMenu } from '../../shared/menu.js';
import { morph } from '../../shared/morph.js';
import { renderToast } from '../../shared/noticeView.js';
import { runtimeKeysOf, shortcutLabelOf } from '../../shared/shortcuts.js';
import { isNarrow } from '../../shared/widths.js';
import { askArchiveSection } from './archiveSection.js';
import { doneLabel } from './commands.js';
import { CODE_FRESH_MS, COPIED_SHOW_MS, copyCode, instantChip, isLinkFresh, openLink } from './instant.js';
import { mailKind } from './kinds.js';
import { groupMail, inboxConversation, inboxItemsOf, inboxOf } from './list.js';
import { buildTrackingModel, trackingLabelOf as defaultTrackingLabelOf } from './trackingRoute.js';

export { CODE_FRESH_MS, COPIED_SHOW_MS };
const JUST_IN_WINDOW_MS = 24 * 3_600_000;
const JUST_IN_LIMIT = 10;
const LOOK_MS = 2000;
/** How often a visible page tells the server that someone is looking, so that it reads mail more often. */
const WATCH_MS = 10_000;

const isInboxView = (state) => state.section === 'mail' && state.statusFilter === 'active' && !String(state.query || '').trim();
const senderName = (item) => {
  const name = String(item.author || '').replace(/ <[^<>]*>$/, '');
  return /@privaterelay\.appleid\.com$/i.test(name) ? 'Hide My Email' : name || 'Unknown sender';
};

const minutesAgo = (at, now) => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(at);
};

/** The fresh codes of the shown inbox, newest first. A copied one stays a moment to say "Copied". */
export function freshCodes(state, now = Date.now()) {
  const copied = state.mail.copiedCodes || {};
  return inboxItemsOf(state)
    .filter((item) => item.mail?.signInCode && now - (item.publishedAt || 0) < CODE_FRESH_MS
      && (!copied[item.id] || now - copied[item.id] < COPIED_SHOW_MS))
    .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
}

/** Sign-in and confirmation links that still work, newest first. A mail with a code is shown by its code. */
const freshLinks = (state, now) => inboxItemsOf(state)
  .filter((item) => !item.mail?.signInCode && isLinkFresh(item, now))
  .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));

/** When the server found it, or else the date it was sent. */
const arrivalOf = (item) => Math.max(item.mail?.arrivedAt || 0, item.publishedAt || 0);

/** Latest message per conversation in the active inbox, newest first. */
function inboxHeads(state) {
  const newest = new Map();
  for (const item of inboxItemsOf(state)) {
    const key = inboxConversation(item);
    const before = newest.get(key);
    if (!before || (item.publishedAt || 0) > (before.publishedAt || 0)) newest.set(key, item);
  }
  return [...newest.values()].sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
}

/** Conversations that came in since the person last looked, newest first. */
export function justInItems(state) {
  const since = state.mail.lookedAt;
  if (!Number.isFinite(since) || since <= 0) return [];
  const seen = state.mail.justInSeen || new Set();
  return inboxHeads(state)
    .filter((item) => arrivalOf(item) > since && !item.read && !seen.has(item.id));
}

export const justInCount = (state) => (state.mail?.isOn ? justInItems(state).length : 0);

/** Where a conversation was filed, as a quiet label for the Just in sheet. */
export function filedWhere(groups, item, trackingLabelOf = null) {
  if (item.mail?.signInCode) return 'Codes';
  const tracked = trackingLabelOf?.(item);
  if (tracked) return tracked;
  const conversation = inboxConversation(item);
  const group = groups.find(({ items }) => items.some((one) => one.id === item.id || inboxConversation(one) === conversation));
  const kind = mailKind(item);
  if (!group) {
    if (kind === 'newsletter') return 'Newsletters';
    if (kind === 'promotion') return 'Promotions';
    return 'Inbox';
  }
  if (group.id === 'new') return 'Not sorted yet';
  if (group.id === 'matters') return group.title || 'Needs a reply';
  if (kind === 'newsletter' || group.id === 'held-newsletter') return 'Newsletters';
  if (kind === 'promotion' || group.id === 'held-promotion') return 'Promotions';
  if (group.section === 'knowing') return 'Worth knowing';
  if (group.section === 'held') return group.title || 'Lower priority';
  return group.title || 'Inbox';
}

/** The conversations of the last 24 hours, newest first; when there are none, the newest rows of the inbox. */
function recentHeads(state, now) {
  const heads = inboxHeads(state);
  const lastDay = heads.filter((item) => arrivalOf(item) >= now - JUST_IN_WINDOW_MS);
  return lastDay.length ? lastDay : heads.slice(0, JUST_IN_LIMIT);
}

const arrivalRow = (item, now, where, fresh) => ({
  item,
  time: renderTime(item.publishedAt, { now }),
  sender: senderName(item),
  subject: item.title || '(no subject)',
  where,
  fresh,
});

/** Says where each conversation was filed. */
function filer(state, now, trackingLabelOf) {
  const groups = groupMail(state, inboxOf(state), now);
  const labelOf = trackingLabelOf || ((item) => defaultTrackingLabelOf(state, item, now));
  return (item) => filedWhere(groups, item, labelOf);
}

/** Up to 10 recent arrivals (last 24 hours, newest first; falls back to newest inbox rows if older). */
export function recentArrivals(state, now = Date.now(), { limit = JUST_IN_LIMIT, freshIds = null, trackingLabelOf = null } = {}) {
  const list = recentHeads(state, now).slice(0, limit);
  if (!list.length) return [];
  const freshSet = freshIds || new Set(justInItems(state).map(({ id }) => id));
  const whereOf = filer(state, now, trackingLabelOf);
  return list.map((item) => arrivalRow(item, now, whereOf(item), freshSet.has(item.id)));
}

/** Always-present one-line Just in strip above the Mail list; hidden only when the inbox is empty. */
export function renderJustIn(state, now = Date.now()) {
  if (!isInboxView(state)) return '';
  const heads = inboxHeads(state);
  if (!heads.length) return '';
  const latest = heads[0];
  const since = state.mail.lookedAt;
  const seen = state.mail.justInSeen || new Set();
  const fresh = Number.isFinite(since) && since > 0
    ? heads.filter((item) => arrivalOf(item) > since && !item.read && !seen.has(item.id)).length
    : 0;
  const time = renderTime(latest.publishedAt, { now });
  const summary = `${senderName(latest)} · ${latest.title || '(no subject)'}`;
  const label = fresh ? `Just in, ${fresh} new. Latest: ${summary}` : `Just in. Latest: ${summary}`;
  return `<button type="button" class="ji" data-action="mail-just-in" data-key="mail-just-in" aria-haspopup="dialog" aria-expanded="false" aria-label="${escapeHtml(label)}">
    <b>Just in</b>${fresh ? `<span class="jn">${fresh} new</span>` : ''}${latest.mail?.signInCode && now - (latest.publishedAt || 0) < CODE_FRESH_MS ? `<span class="ichip is-code">Code <b>${escapeHtml(String(latest.mail.signInCode))}</b></span>` : ''}<span class="jl">${time}${escapeHtml(summary)}</span>${iconSvg('down', 15)}
  </button>`;
}

/** The quick actions of a row: the same two as on the rows of the list, with the same names and keys. */
function renderRowActions(state, { item, subject }) {
  if (!state || state.isReadOnly) return '';
  const act = (action, icon, label) => {
    const key = shortcutLabelOf(state.shortcuts, action);
    return `<button type="button" class="jr-act" data-action="${action}" data-id="${escapeHtml(item.id)}" aria-label="${escapeHtml(`${label}: ${subject}`)}" title="${escapeHtml(key ? `${label} (${key})` : label)}">${iconSvg(icon, 16)}</button>`;
  };
  return `<div class="jr-acts">${act('later', 'later', 'Later')}${act('done', 'archive', doneLabel(state))}</div>`;
}

/** The notice stands in the panel only when all its buttons work there. */
const fitsInPanel = (toast) => Boolean(toast) && !toast.said && !toast.offer && (!toast.undoAction || toast.undoAction === 'undo');

/**
 * Render the HTML inside the Just in popover (up to 10 lines, newest first).
 * @param {any[]} arrivals @param {{ state?: any, current?: string, notice?: any }} [options]   Without `state` there are no actions
 */
export function renderJustInPopoverHtml(arrivals, { state = null, current = '', notice = null } = {}) {
  const canArchiveAll = state && !state.isReadOnly && arrivals.length > 1;
  return `<div class="pop jip" data-just-in-pop>
    <div class="ph"><b>Just in</b><span>Newest first · the last 24 hours</span><button type="button" class="cl" data-ji-close aria-label="Close Just in" title="Close (Esc)">${iconSvg('close', 15)}</button></div>
    ${arrivals.length ? `<div class="ji-rows" role="list" data-key="ji-rows">
      ${arrivals.map((arrival) => {
        const { item, time, sender, subject, where, fresh } = arrival;
        const key = inboxConversation(item);
        const instant = state ? instantChip(state, item) : '';
        return `<div class="jr${key === current ? ' on' : ''}" role="listitem" data-key="${escapeHtml(key)}" data-ji-id="${escapeHtml(item.id)}">
        <button type="button" class="jr-open">
          ${time}
          <div class="jr-body"><b>${fresh ? '<i class="nd" aria-hidden="true"></i>' : ''}<span dir="auto">${escapeHtml(sender)}</span></b><span dir="auto">${escapeHtml(subject)}</span></div>
          <em>${escapeHtml(where)}</em>
        </button>
        ${instant ? `<div class="mail-instant">${instant}</div>` : ''}
        ${renderRowActions(state, arrival)}
      </div>`;
      }).join('')}
    </div>` : '<p class="ji-empty" role="status" data-key="ji-empty">Nothing new in the last 24 hours.</p>'}
    ${fitsInPanel(notice) ? `<div class="ji-notice" data-key="ji-notice">${renderToast(notice, state)}</div>` : ''}
    <div class="pf" data-key="ji-foot">${arrivals.length ? '<span>Opening one shows it in the list too.</span>' : ''}${canArchiveAll ? `<button type="button" class="b t" data-ji-archive-all data-key="ji-archive-all">Archive all ${arrivals.length}</button>` : ''}<button type="button" class="b t" data-ji-newest data-key="ji-newest">Show all by Newest</button></div>
  </div>`;
}

let activeJustIn = null;

export function closeJustInPopover(giveFocusBack = true) {
  if (!activeJustIn) return false;
  const { host, stop } = activeJustIn;
  // With the last mail of the inbox archived, the strip went too. After Undo it is another one.
  const anchor = activeJustIn.anchor?.isConnected ? activeJustIn.anchor : document.querySelector('[data-action="mail-just-in"]');
  activeJustIn = null;
  stop.abort();
  host.remove();
  if (anchor?.isConnected) {
    anchor.setAttribute('aria-expanded', 'false');
    anchor.classList.remove('on');
    if (giveFocusBack) anchor.focus({ preventScroll: true });
  }
  return true;
}

function placeUnderStrip(host, anchor) {
  const gap = 6;
  const edge = 12;
  const rect = anchor.getBoundingClientRect();
  const box = host.getBoundingClientRect();
  const left = Math.max(edge, Math.min(rect.left, window.innerWidth - box.width - edge));
  const top = Math.min(rect.bottom + gap, Math.max(edge, window.innerHeight - 260));
  host.style.left = `${left}px`;
  host.style.top = `${top}px`;
  host.style.setProperty('--ji-room', `${Math.max(240, window.innerHeight - top - edge)}px`);
}

/**
 * Open the Just in sheet over the list. Marks arrivals as seen so the "N new" pill clears.
 * It stays open while its rows are archived or put off: those are the actions of the list (`toggleDone`, `toggleLater`),
 * and the sheet draws again what is still in the inbox. Mail that arrives meanwhile waits for the next opening.
 */
export function openJustInPopover({ store, state, anchor, trackingLabelOf = null }) {
  const isSame = activeJustIn?.anchor === anchor;
  closeMenu(false);
  closeJustInPopover(false);
  if (isSame) return;

  const now = Date.now();
  const freshIds = new Set(justInItems(state).map(({ id }) => id));
  const atOpening = recentHeads(state, now);
  if (!atOpening.length) return;
  const order = atOpening.map(inboxConversation);
  const fresh = new Set(atOpening.filter(({ id }) => freshIds.has(id)).map(inboxConversation));
  const whereOf = filer(state, now, trackingLabelOf);
  const where = new Map(atOpening.map((item) => [inboxConversation(item), whereOf(item)]));
  const noticeBefore = state.toast?.id;
  let current = order[0];
  /** What was put away from here. When it comes back, by Undo or because it failed, it is the chosen row again. */
  const away = new Set();

  // Opening Just in marks arrivals as seen so the pill clears, while keeping the fresh dots in this sheet.
  if (freshIds.size > 0) store.markInboxLooked(now);

  const host = document.createElement('div');
  host.className = 'design-popover ji-popover';
  host.setAttribute('data-part', 'mail-just-in');
  host.setAttribute('role', 'dialog');
  host.setAttribute('aria-label', 'Just in');

  /** What is still in the inbox of the conversations at opening, in the same order. */
  const waiting = () => {
    const heads = new Map(inboxHeads(store.getState()).map((item) => [inboxConversation(item), item]));
    return order.flatMap((key) => (heads.has(key) ? [heads.get(key)] : []));
  };
  const shown = () => waiting().slice(0, JUST_IN_LIMIT);
  const rows = () => [...host.querySelectorAll('.jr[data-ji-id]')];
  const focusCurrent = () => {
    const row = rows().find((one) => one.dataset.key === current);
    const target = row?.querySelector('.jr-open') || host.querySelector('[data-ji-close]');
    target?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  };

  let drawn = '';
  function draw() {
    const latest = store.getState();
    const items = shown();
    const keys = items.map(inboxConversation);
    const back = keys.find((key) => away.has(key));
    for (const key of keys) away.delete(key);
    if (back) current = back;
    else if (!keys.includes(current)) current = keys[0] || '';
    const notice = latest.toast?.id !== noticeBefore ? latest.toast : null;
    const html = designSurface(latest, renderJustInPopoverHtml(
      items.map((item, n) => arrivalRow(item, now, where.get(keys[n]), fresh.has(keys[n]))),
      { state: latest, current, notice },
    ), 'route-design-justin');
    if (html === drawn) return;
    drawn = html;
    const hadFocus = host.contains(document.activeElement);
    host.toggleAttribute('data-has-notice', fitsInPanel(notice));
    morph(host, html);
    if (back ? hadFocus || document.activeElement === document.body : hadFocus && !host.contains(document.activeElement)) focusCurrent();
  }

  draw();
  document.body.append(host);
  if (anchor) {
    placeUnderStrip(host, anchor);
    anchor.setAttribute('aria-expanded', 'true');
    anchor.classList.add('on');
  }

  const stop = new AbortController();
  const { signal } = stop;
  activeJustIn = { anchor, host, stop };

  /** @param {string} id @param {'done' | 'later'} action */
  function putAway(id, action) {
    const items = waiting();
    const at = items.findIndex((item) => item.id === id);
    if (at < 0 || store.getState().isReadOnly) return;
    const key = inboxConversation(items[at]);
    const next = items[at + 1] || items[at - 1];
    current = next ? inboxConversation(next) : '';
    if (action === 'done') store.toggleDone(id);
    else store.toggleLater(id);
    if (!waiting().some((item) => inboxConversation(item) === key)) away.add(key);
    else current = key;
    draw();
    focusCurrent();
  }

  function archiveAll(el) {
    const items = shown();
    askArchiveSection({ state: store.getState(), el, items, title: 'Just in', archive: () => {
      if (store.getState().isReadOnly) return;
      void store.archiveMails(items);
      const left = new Set(waiting().map(inboxConversation));
      for (const key of items.map(inboxConversation)) if (!left.has(key)) away.add(key);
      draw();
      focusCurrent();
    } });
  }

  function open(id) {
    closeJustInPopover(false);
    const tracking = buildTrackingModel(store.getState());
    if (tracking.routedIds.has(id) && store.trackingRevealMail?.(id, { isNarrow: isNarrow() })) {
      return;
    }
    store.selectItem(id, { openMobile: isNarrow(), reveal: true });
  }

  function step(delta) {
    const keys = rows().map((row) => row.dataset.key);
    if (!keys.length) return;
    const isInRow = document.activeElement?.closest?.('.jr');
    const at = isInRow || delta > 0 ? keys.indexOf(current) : keys.length;
    current = isInRow ? keys[(at + delta + keys.length) % keys.length] : keys[delta > 0 ? Math.max(0, at) : keys.length - 1];
    draw();
    focusCurrent();
  }

  host.addEventListener('click', (event) => {
    // A sign-in link opens by itself.
    if (event.target.closest('a')) return;
    const pressed = event.target.closest('button');
    if (pressed?.hasAttribute('data-ji-close')) {
      closeJustInPopover(true);
      return;
    }
    if (pressed?.hasAttribute('data-ji-newest')) {
      closeJustInPopover(false);
      store.setInboxLook('newest');
      return;
    }
    if (pressed?.hasAttribute('data-ji-archive-all')) return archiveAll(pressed);
    // The sheet stands outside the page, so what its buttons do is done here.
    const action = pressed?.dataset.action;
    if (action === 'mail-copy-code') return void (copyCode(store, pressed.dataset.id) && draw());
    if (action === 'undo') return void store.undo();
    if (action === 'dismiss-toast') return store.dismissToast();
    if (action === 'done' || action === 'later') return putAway(pressed.dataset.id, action);
    const row = event.target.closest('.jr[data-ji-id]');
    if (row) open(row.dataset.jiId);
  }, { signal });

  host.addEventListener('focusin', (event) => {
    const key = event.target.closest('.jr')?.dataset.key;
    if (!key || key === current) return;
    current = key;
    draw();
  }, { signal });

  // The keys of the list, for the row that is chosen here. They work while the focus is in the sheet or nowhere, and never
  // reach the list behind it.
  function onKey(event) {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target !== document.body && !host.contains(event.target)) return;
    const { shortcuts } = store.getState();
    const lower = event.key.toLowerCase();
    const isKey = (id, withShift = false) => {
      const keys = runtimeKeysOf(shortcuts, id);
      return keys.includes(event.key) || ((!event.shiftKey || withShift || lower.startsWith('arrow')) && keys.includes(lower));
    };
    const row = rows().find((one) => one.dataset.key === current);
    const did = (act) => {
      event.preventDefault();
      event.stopPropagation();
      act();
    };
    if (isKey('next')) return did(() => step(1));
    if (isKey('previous')) return did(() => step(-1));
    // Holding the key does not empty the sheet.
    if (isKey('done', true)) return did(() => { if (row && !event.repeat) putAway(row.dataset.jiId, 'done'); });
    if (isKey('later')) return did(() => { if (row && !event.repeat) putAway(row.dataset.jiId, 'later'); });
    if (isKey('open')) {
      // Enter and the space bar press the button that has the focus.
      if (['Enter', ' '].includes(event.key) && event.target.closest('button')) return;
      did(() => { if (row && !event.repeat) open(row.dataset.jiId); });
    }
  }

  // The question before "Archive all" is a menu of its own over the sheet.
  const isInMenu = (target) => !host.contains(target) && Boolean(target?.closest?.('.pop'));
  document.addEventListener('pointerdown', (event) => {
    if (!host.contains(event.target) && !isInMenu(event.target) && !anchor?.contains?.(event.target)) closeJustInPopover(false);
  }, { capture: true, signal });
  document.addEventListener('keydown', (event) => {
    if (isInMenu(event.target)) return;
    if (event.key !== 'Escape') return onKey(event);
    event.preventDefault();
    event.stopPropagation();
    closeJustInPopover(true);
  }, { capture: true, signal });
  window.addEventListener('resize', () => closeJustInPopover(false), { signal });
  signal.addEventListener('abort', store.subscribe((latest) => {
    if (latest.section !== 'mail') closeJustInPopover(false);
    else draw();
  }), { once: true });

  focusCurrent();
}

/** @param {any} state */
export function renderCodes(state, now = Date.now()) {
  if (!isInboxView(state)) return '';
  const codes = freshCodes(state, now);
  const links = freshLinks(state, now);
  if (!codes.length && !links.length) return '';
  const copied = state.mail.copiedCodes || {};
  const rows = codes.map((item) => {
    const code = String(item.mail.signInCode);
    const id = escapeHtml(item.id);
    const isCopied = Boolean(copied[item.id]);
    return `<div class="cs code-row" data-key="code-${id}">
      <span class="ti" aria-hidden="true">${iconSvg('key', 16)}</span>
      <button type="button" class="code-from" data-action="select-item" data-id="${id}">
        <span class="code-meta">${escapeHtml(senderName(item))} · ${escapeHtml(minutesAgo(item.publishedAt, now))}</span>
        <b class="code-value" aria-label="Code ${escapeHtml(code.split('').filter((one) => one.trim()).join(' '))}">${escapeHtml(code)}</b>
      </button>
      <button type="button" class="b sm code-copy${isCopied ? ' on' : ''}" data-action="mail-copy-code" data-id="${id}" aria-label="${isCopied ? 'Copied' : `Copy code from ${escapeHtml(senderName(item))}`}">${iconSvg(isCopied ? 'check' : 'copy', 15)}<span aria-live="polite">${isCopied ? 'Copied' : 'Copy'}</span></button>
    </div>`;
  }).join('') + links.map((item) => {
    const id = escapeHtml(item.id);
    const link = item.mail.signInLink;
    return `<div class="cs code-row" data-key="link-row-${id}">
      <span class="ti" aria-hidden="true">${iconSvg('key', 16)}</span>
      <button type="button" class="code-from" data-action="select-item" data-id="${id}">
        <span class="code-meta">${escapeHtml(senderName(item))} · ${escapeHtml(minutesAgo(item.publishedAt, now))}</span>
        <b class="link-value">${link.kind === 'verify' ? 'Confirm your address' : 'Sign-in link'}</b>
      </button>
      ${openLink(link, item.id, 'b sm code-copy', link.kind === 'verify' ? 'Confirm' : 'Open')}
    </div>`;
  }).join('');
  return `<div class="mail-codes" role="region" aria-label="Sign-in codes and links" data-key="mail-codes">${rows}</div>`;
}

/** One slim "Due today · N" line under Just in / Codes when Tracking has items for today. */
export function renderDueToday(state, now = Date.now()) {
  if (!isInboxView(state)) return '';
  const { today } = buildTrackingModel(state, now);
  if (!today.length) return '';
  const names = today.map(({ title }) => title).filter(Boolean).join(' · ');
  const label = `Due today, ${today.length}${names ? `: ${names}` : ''}. Open Tracking`;
  return `<button type="button" class="tb" data-action="tracking-open-panel" data-key="mail-due-today" aria-label="${escapeHtml(label)}">
    <span class="ti" aria-hidden="true">${iconSvg('parcel', 16)}</span>
    <div><b>Due today · ${today.length}</b>${names ? `<span>${escapeHtml(names)}</span>` : ''}</div>
    ${iconSvg('forward', 15)}
  </button>`;
}

/**
 * Keeps "last looked" and what was opened. @param {{ store: any }} options
 * @returns {() => void}
 */
export function watchJustIn({ store, call }) {
  let enteredAt = 0;
  let lastWatch = 0;
  // While the page is visible, the server reads mail more often: at once on coming back to the page, then every few seconds.
  const watch = () => {
    const state = store.getState();
    // Only with a mail account: without one there is nothing to read, and no Mail part may be running.
    if (!call || !state.mail?.isOn || !(state.server?.mail?.list || []).length || document.visibilityState === 'hidden') return;
    lastWatch = Date.now();
    void call('/api/mail/watching', { place: state.section === 'mail' ? 'mail' : 'other' }).catch(() => {});
  };
  const timer = setInterval(() => { if (Date.now() - lastWatch >= WATCH_MS - 500) watch(); }, WATCH_MS);
  let lastOpened = null;
  const looking = (state) => state.section === 'mail' && isInboxView(state) && document.visibilityState !== 'hidden';
  // Marking notifies the store, which runs `update` again at once: so what is kept here changes first.
  const leave = () => {
    const since = enteredAt;
    enteredAt = 0;
    if (since && Date.now() - since >= LOOK_MS) store.markInboxLooked();
  };
  let lastSection = '';
  const update = (state) => {
    if (!state.mail?.isOn) return;
    if (state.section === 'mail' && lastSection !== 'mail') watch();
    lastSection = state.section;
    if (!state.mail.lookedAt) store.markInboxLooked();
    if (looking(state)) enteredAt ||= Date.now();
    else if (enteredAt) leave();
    const opened = state.openedId;
    const isNew = opened && opened !== lastOpened;
    lastOpened = opened;
    if (isNew && state.section === 'mail') store.markJustInSeen(opened);
  };
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') return leave();
    watch();
    update(store.getState());
  };
  document.addEventListener('visibilitychange', onVisibility);
  const unsubscribe = store.subscribe(update);
  // The page may have shown the inbox before this started: that is the first look.
  update(store.getState());
  return () => {
    unsubscribe();
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
