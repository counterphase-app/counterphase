import { listedIds } from '../../shared/listWindow.js';
import { escapeHtml } from '../../shared/html.js';
import { iconSvg } from '../../shared/icons.js';
import { openMenu } from '../../shared/menu.js';
import { isFeedItem, isFeedSection } from './edition.js';
import { feedLookOf } from './flow/state.js';

export const canSelectFeed = (state) => isFeedSection(state.section) && state.isServerMode
  && !state.isReadOnly && state.statusFilter === 'active' && !state.catchUp?.isOpen && ['priority', 'list'].includes(feedLookOf(state));
const selectable = (item) => isFeedItem(item) && item.status === 'active' && !item.hiddenBy;
const scopeOf = (state) => [state.section, state.query, state.feed?.topic, state.feed?.socialNetwork, state.feed?.mediaKind, feedLookOf(state)].join('\0');
const visible = (state) => new Set(state.visibleItems.filter(selectable).map(({ id }) => id));

export function feedSelectionSlice(core) {
  let selection = null;
  core.reconcileFeedSelection = (state) => {
    if (!selection) return null;
    if (!canSelectFeed(state) || selection.scope !== scopeOf(state)) return (selection = null);
    const ids = visible(state);
    if ([...selection.ids].some((id) => !ids.has(id))) {
      selection = { ...selection, anchor: null, ids: new Set([...selection.ids].filter((id) => ids.has(id))) };
    }
    return selection;
  };
  return {
    toggleFeedSelection() {
      const state = core.getState();
      if (selection) selection = null;
      else if (canSelectFeed(state)) selection = { scope: scopeOf(state), ids: new Set(), anchor: null };
      core.notify();
    },
    clearFeedSelection({ quiet = false } = {}) {
      if (!selection) return;
      selection = null;
      if (!quiet) core.notify();
    },
    selectFeedItem(id, range = null) {
      const state = core.getState();
      if (!canSelectFeed(state)) return;
      const here = visible(state);
      if (!here.has(id)) return;
      const ids = new Set(selection?.ids);
      const anchor = range?.indexOf(selection?.anchor ?? state.selectedId) ?? -1;
      const end = range?.indexOf(id) ?? -1;
      if (anchor >= 0 && end >= 0) {
        for (const one of range.slice(Math.min(anchor, end), Math.max(anchor, end) + 1)) if (here.has(one)) ids.add(one);
      } else if (!ids.delete(id)) ids.add(id);
      selection = { scope: scopeOf(state), ids, anchor: anchor >= 0 && end >= 0 ? range[anchor] : id };
      core.notify();
    },
    actOnFeedItems(ids, action) {
      const state = core.getState();
      if (!canSelectFeed(state) || !Object.hasOwn(actions, action)) return;
      const here = visible(state);
      const chosen = new Set(ids);
      if (!chosen.size || [...chosen].some((id) => !here.has(id))) return;
      selection = null;
      const { words, change } = actions[action];
      const label = words(quantity(chosen.size));
      core.mutateItems(label, (items) => {
        for (const item of items) {
          if (chosen.has(item.id)) Object.assign(item, change);
        }
      }, label, action === 'read' || action === 'unread' ? { readIds: chosen } : undefined);
    },
  };
}

const actions = {
  done: { words: (n) => `Marked ${n} done`, change: { status: 'done', pinned: false, briefDay: '' } },
  later: { words: (n) => `Moved ${n} to Later`, change: { status: 'later' } },
  read: { words: (n) => `Marked ${n} as read`, change: { read: true } },
  unread: { words: (n) => `Marked ${n} as unread`, change: { read: false } },
};
const quantity = (count) => `${count} ${count === 1 ? 'item' : 'items'}`;

export function feedSelectionControl(state, item, className) {
  if (!state.feedSelection || !selectable(item)) return '';
  const checked = state.feedSelection.ids.has(item.id);
  return `<button type="button" class="${className} feed-select-row" data-action="feed-select-row" data-id="${escapeHtml(item.id)}" role="checkbox" aria-checked="${checked}" aria-label="Select ${escapeHtml(item.title)}"><span aria-hidden="true">${checked ? iconSvg('check', 13) : ''}</span></button>`;
}

export const feedSelectable = (state, item) => canSelectFeed(state) && selectable(item) ? ' data-feed-selectable' : '';

export function feedRange(anchor) {
  const list = anchor.closest('[data-part="list"]');
  return listedIds(list, '[data-feed-selectable]');
}

export function renderFeedSelectButton(state) {
  if (!canSelectFeed(state) || !state.visibleItems?.some(selectable)) return '';
  const active = Boolean(state.feedSelection);
  const label = active ? 'Exit selection' : 'Select';
  // An icon alone did not say what it does, so the word is shown too.
  return `<button type="button" class="icon-btn is-labelled feed-select-btn" data-action="feed-select-mode" aria-pressed="${active}" title="${active ? 'Stop selecting' : 'Select several items to archive or save them together'}">${iconSvg(active ? 'close' : 'many', 17)}<span>${active ? 'Cancel' : label}</span></button>`;
}

export function renderFeedSelection(state) {
  if (!state.feedSelection) return '';
  const selection = state.feedSelection;
  const count = selection?.ids.size || 0;
  const selected = count ? state.visibleItems.filter(({ id }) => selection.ids.has(id)) : [];
  return `<div class="feed-selection" role="group" aria-label="Feed selection">
    ${selection ? `<span class="mail-selection-count" role="status">${count} selected</span>` : ''}
    ${count ? `<button type="button" class="btn" data-action="feed-act-selected" data-id="done">Done</button>
      <button type="button" class="btn" data-action="feed-act-selected" data-id="later">Later</button>
      ${selected.some(({ read }) => !read) ? '<button type="button" class="btn" data-action="feed-act-selected" data-id="read">Mark as read</button>' : ''}
      ${selected.some(({ read }) => read) ? '<button type="button" class="btn" data-action="feed-act-selected" data-id="unread">Mark as unread</button>' : ''}` : ''}
  </div>`;
}

export function feedArchiveButton(state, items) {
  if (!state.feedSelection || !canSelectFeed(state)) return '';
  const ids = [...new Set(items.filter(selectable).map(({ id }) => id))];
  if (!ids.length) return '';
  return `<button type="button" class="group-head-pill feed-archive-all" data-action="feed-archive-all" data-items="${escapeHtml(JSON.stringify(ids))}">Mark all done</button>`;
}

export const feedSelectionActions = {
  'feed-select-mode': ({ store }) => store.toggleFeedSelection(),
  'feed-select-row': ({ store, id, el, event }) => store.selectFeedItem(id, event.shiftKey ? feedRange(el) : null),
  'feed-act-selected'({ store, id }) {
    const { feedSelection } = store.getState();
    if (feedSelection?.ids.size) store.actOnFeedItems(feedSelection.ids, id);
  },
  'feed-archive-all'({ store, el }) {
    const encoded = el.dataset.items;
    const ids = JSON.parse(encoded || '[]');
    if (!ids.length || !canSelectFeed(store.getState())) return;
    openMenu(el, [
      { label: `Mark ${quantity(ids.length)} done`, icon: 'archive', act: () => {
        if (el.isConnected && el.dataset.items === encoded) store.actOnFeedItems(ids, 'done');
      } },
      { label: 'Keep', act: () => {} },
    ], 'Mark all done');
  },
};
