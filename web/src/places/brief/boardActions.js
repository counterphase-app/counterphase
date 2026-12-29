/**
 * Acting from the one-page Brief (Test 8, decision 3): open a row in place, reply, archive or mark done, save, play.
 * The reply reuses the "Waiting for you" logic of Test 7 (a draft through Mail, sent as Mail sends it, with Undo).
 * Archive and Done take the row out of the page at once, before the store hears of it, so nothing waits for a render.
 */
import { quickReplies } from '../mail/replyBar.js';
import { hasOwnText } from '../mail/signature.js';
import { itemClicks } from '../../shared/itemClicks.js';
import { openMenu } from '../../shared/menu.js';
import { afterNextPaint } from '../../shared/afterPaint.js';
import { runtimeKeysOf } from '../../shared/shortcuts.js';
import { wishMenuEntries } from '../feed/quickActions.js';
import { feedbackActions } from './feedback.js';
import { cardMenuEntries, hideLonger, showLonger } from './longer.js';

const rowOf = (root, id) => root?.querySelector?.(`[data-key="br-${CSS.escape(id)}"]`) || null;
/** The reply written on an open row: the composer's own editor, for the same draft. */
const replyOf = (root, id) => rowOf(root, id)?.querySelector('#draft-text') || null;
const tileOf = (root, id) => root?.querySelector?.(`[data-key="mt-${CSS.escape(id)}"]`) || null;
const focusSoon = (find) => globalThis.requestAnimationFrame?.(() => find()?.focus?.({ preventScroll: false }));

/**
 * Brings a reply into view in the column that scrolls: its buttons (Send) first, then as much above them as fits. Again
 * a frame later, when the open row's measured height has settled which rows stand around it.
 */
function revealReply(root, id, again = true) {
  globalThis.requestAnimationFrame?.(() => {
    const row = rowOf(root, id);
    if (!row?.contains(document.activeElement)) return;
    row.querySelector('.reply-box')?.scrollIntoView?.({ block: 'nearest' });
    row.querySelector('.bo-acts')?.scrollIntoView?.({ block: 'nearest' });
    if (again) revealReply(root, id, false);
  });
}

/** A mail opened in place has its draft ready, with the AI's first suggestion when the person has not written yet. */
async function prepareReply(store, id) {
  const state = store.getState();
  const item = state.items.find((one) => one.id === id);
  if (state.isReadOnly || item?.kind !== 'mail' || item.mail?.box !== 'inbox') return;
  if (!state.mail.details[id]?.answer || !state.mail.drafts[state.mail.details[id].answer]) await store.answerMail(id);
  const now = store.getState();
  const draft = now.mail.drafts[now.mail.details[id]?.answer];
  // Only a reply that the row may suggest: never a yes to a day or a time that the person did not give.
  const [first] = quickReplies(now, item);
  if (now.briefOpenId === id && draft && !hasOwnText(now, draft) && first) store.suggestInDraft(id, first.index);
}

/** Takes the row out of the page now; the next render agrees and leaves the DOM as it is. */
export function removeRow(root, id) {
  const row = rowOf(root, id) || tileOf(root, id);
  if (!row) return false;
  row.remove();
  return true;
}

async function openRow({ store, id, root }, { focusReply = false } = {}) {
  store.openBriefRow(id);
  focusSoon(() => (focusReply && replyOf(root, id)) || rowOf(root, id)?.querySelector('.bd-x'));
  await prepareReply(store, id);
  if (!focusReply) return;
  focusSoon(() => replyOf(root, id));
  revealReply(root, id);
}

export const boardActions = {
  ...feedbackActions,
  /** The longer summary on the card itself, and back. */
  'brief-item-longer': ({ store, id }) => void showLonger(store, id),
  'brief-item-shorter': ({ store, id }) => hideLonger(store, id),
  'brief-row-open': (context) => {
    const { store, id } = context;
    if (store.peek().briefOpenId === id) return boardActions['brief-row-go'](context);
    return openRow(context);
  },
  'brief-row-close'({ store, id, root }) {
    store.openBriefRow(null);
    focusSoon(() => rowOf(root, id)?.querySelector('.bo-open'));
  },
  'brief-row-reply': (context) => openRow(context, { focusReply: true }),
  'brief-row-done'({ store, id, root, event }) {
    event?.stopPropagation?.();
    removeRow(root, id);
    if (store.peek().briefOpenId === id) store.openBriefRow(null, { quiet: true });
    store.toggleDone(id);
  },
  'brief-row-save'({ store, id, event }) {
    event?.stopPropagation?.();
    store.toggleSave(id);
  },
  async 'brief-row-send'({ store, id, root }) {
    const state = store.getState();
    const draftId = state.mail.details[id]?.answer;
    // What is typed is in the draft already, as in the composer.
    if (!draftId || !hasOwnText(state, state.mail.drafts[draftId])) return replyOf(root, id)?.focus();
    await store.sendDraft(draftId, { again: state.mail.drafts[draftId].draft.state === 'unsure' });
    const after = store.getState().mail.drafts[draftId];
    if (!after || (!after.problem && !after.isAsked)) store.openBriefRow(null);
  },
  /** Send again, from a row whose reply was not sent: the same draft, as it was kept. */
  async 'brief-row-again'({ store, id, el, event }) {
    event?.stopPropagation?.();
    const draftId = el?.dataset.draft || store.getState().mail.details[id]?.answer;
    const one = draftId && store.getState().mail.drafts[draftId];
    if (!one || !['refused', 'unsure'].includes(one.draft.state)) return;
    await store.sendDraft(draftId, { again: one.draft.state === 'unsure' });
  },
  async 'brief-row-suggest'({ store, id, el }) {
    await prepareReply(store, id);
    store.suggestInDraft(id, Number(el.dataset.reply) || 0);
  },
  /** The reply as it is, with its fields and formatting, in the full composer in Mail (from the Brief, or in Mail's reader). */
  'reply-box-full'(context) {
    const { store, id: draftId, root } = context;
    const state = store.getState();
    const id = state.mail.drafts[draftId]?.draft.reply?.id;
    if (!id) return;
    store.shortReply(draftId, false);
    store.carryReply(draftId, true);
    if (state.section !== 'mail') {
      store.openBriefRow(null, { quiet: true });
      itemClicks['select-item']({ ...context, id });
    }
    store.revealDraft(draftId);
    store.expandReply(draftId, true);
    store.carryReply(draftId, false);
    focusSoon(() => root.querySelector(`[data-draft-id="${CSS.escape(draftId)}"]:not(.reply-box) #draft-text`));
  },
  /** The deliberate third step: the item in Mail or Feed, which says "Back to Brief". */
  'brief-row-go'(context) {
    context.store.openBriefRow(null, { quiet: true });
    return itemClicks['select-item'](context);
  },
  'brief-trending-all'({ store }) {
    store.setSection('feed');
    if (store.peek().feed.topic) store.showAllOfFeed();
    if (!store.peek().feed.trendingExpanded) store.toggleTrendingMore();
    store.foldTrending(false);
  },
  /** "1 new" in a heading: the picks as they are now. */
  /** What waited takes its place; the first of it comes into view, and a line stands around the new rows for a moment. */
  async 'brief-show-new'({ store, el, root }) {
    const part = el.dataset.show;
    store.showNewInBrief(part);
    if (part !== 'rows') return;
    await afterNextPaint();
    const rows = [...(root?.querySelectorAll('[aria-labelledby="part-picks"] .br.is-new') || [])].filter((row) => row.getClientRects().length);
    rows[0]?.scrollIntoView({ block: 'nearest' });
    for (const row of rows) row.animate?.([{ boxShadow: 'inset 0 0 0 2px var(--ai)' }, { boxShadow: 'inset 0 0 0 2px var(--ai)' }], { duration: 1400 });
  },
  /** An agent may open the whole edition, but only the person's own press has more written: that is a request to the AI. */
  'brief-longer': ({ store, event }) => store.toggleBriefLonger({ mayWrite: event?.isTrusted === true }),
  'brief-refresh': ({ store }) => void store.refreshBriefEdition(),
  /** A mail the Brief raised itself ("has not heard back"): Not important takes it out at once, with Undo. */
  'brief-row-more'(context) {
    const { store, el, id, root } = context;
    const missedId = el.dataset.missedId;
    const state = store.getState();
    const item = state.items.find((one) => one.id === id);
    openMenu(el, [
      missedId && { label: 'Not important', icon: 'less', act: () => { removeRow(root, id); void store.dismissMissed?.(missedId); } },
      // On a phone a row has no room for Longer and Ask.
      ...(item && !el.closest('.br')?.querySelector('[data-card]')?.getClientRects().length ? cardMenuEntries(store, item) : []),
      { label: 'Open in Mail', icon: 'mail', act: () => boardActions['brief-row-go'](context) },
      item && !item.hiddenBy && { label: 'Tune…', icon: 'sliders', submenu: wishMenuEntries({ store, state, item }), submenuLabel: 'Tune' },
    ].filter(Boolean), 'More actions');
  },
  /** A podcast starts in the mini player and the Brief stays; a video opens the side panel's player (option A). */
  'brief-media-play'({ store, id }) {
    const state = store.getState();
    const item = state.items.find((one) => one.id === id);
    if (item?.kind === 'video' && state.podcast?.playingId !== id) {
      store.setVideoMinimised?.(false);
      if (!state.panel?.isOpen) store.openPanel?.('glance');
    }
    store.togglePodcastPlay(id);
  },
  'brief-media-queue'({ store, id }) {
    if ((store.peek().podcast?.queue || []).includes(id)) store.unqueuePodcast(id);
    else store.queuePodcast(id);
  },
  /** Glance on the weather widget, when that widget is on. Otherwise the hover text names the place, and that is all. */
  'brief-weather'({ store }) {
    if (store.peek().panel?.order?.includes?.('weather')) store.openPanel('glance', { rememberChoice: true });
  },
};

/** Keys on a focused Brief row, as in the lists: Enter opens in place, Enter again or O opens it, R, L, E, S. */
/** More and Less like this count for the row that has the focus, as they do in a list. A tile and a topic use their thumbs. */
function feelKey(event, store, id, thumbs = '') {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const wish = id && ['more', 'less'].find((one) => runtimeKeysOf(store.peek().shortcuts, one).includes(key));
  if (!wish) return false;
  event.preventDefault();
  event.stopPropagation();
  if (thumbs) void feedbackActions[`${thumbs}-${wish}`]({ store, id, event });
  else void store.feel(id, wish);
  return true;
}

export function briefRowKey(event, { store, root, run }) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return false;
  const target = event.target;
  if (!target?.closest || target.closest('textarea, input, [contenteditable="true"]')) return false;
  const row = target.closest('.bd .br, .bd .bo, .bd .so, .bd .item-card, .bd .mt2, .bd .tr');
  if (!row) return false;
  if (row.matches('.item-card')) return feelKey(event, store, row.dataset.id);
  if (row.matches('.mt2')) return feelKey(event, store, row.dataset.id, 'brief');
  if (row.matches('.tr')) return feelKey(event, store, row.dataset.id, 'brief-topic');
  const id = row.dataset.id;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const opened = store.peek().briefOpenId === id;
  const mail = row.dataset.kind === 'mail';
  if (row.matches('.so') && runtimeKeysOf(store.peek().shortcuts, 'openOriginal').includes(key)) {
    const original = row.querySelector('[data-original]');
    if (!original) return false;
    event.preventDefault();
    event.stopPropagation();
    original.click();
    return true;
  }
  const act = {
    Enter: target.closest('button:not(.bo-open)') ? null : opened ? 'brief-row-go' : 'brief-row-open',
    o: 'brief-row-go',
    Escape: opened ? 'brief-row-close' : null,
    r: mail ? 'brief-row-reply' : null,
    e: 'brief-row-done',
    s: mail ? null : 'brief-row-save',
    l: mail ? 'later' : null,
  }[key];
  if (!act) return row.dataset.kind === 'event' ? false : feelKey(event, store, id);
  event.preventDefault();
  event.stopPropagation();
  if (act === 'later') {
    row.querySelector('[data-menu="mailLater"]')?.click();
    return true;
  }
  run(act, { store, root, id, el: row, event });
  return true;
}
