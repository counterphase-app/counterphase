import { focusReader } from '../frame/focus.js';
import { isCards, isFlow } from '../places/feed/flow/state.js';
import { isNarrow } from './widths.js';
import { feedRange } from '../places/feed/selection.js';

/** A row of the list opens beside it, and so does another report of its event. What stands elsewhere, as in the Brief or the side panel, opens in its own place. */
function open({ store, id, el, event }) {
  const state = event?.isTrusted ? (store.inputView?.() ?? store.getState()) : store.getState();
  if (el?.hasAttribute('data-feed-selectable') && !event?.altKey
    && (event?.metaKey || event?.ctrlKey || event?.shiftKey || state.feedSelection)) {
    event?.preventDefault();
    return store.selectFeedItem(id, event?.shiftKey ? feedRange(el) : null);
  }
  if (el?.hasAttribute('data-mail-selectable')) {
    if (event && !event.altKey && (event.metaKey || event.ctrlKey || event.shiftKey)) {
      if (store.selectInboxMail(id, event.shiftKey)) event.preventDefault();
      return;
    }
    store.clearMailSelection({ quiet: true });
  }
  const { section, visibleItems } = state;
  const openCover = isNarrow() || isCards(state) || isFlow(state);
  if (section !== 'today' && section !== 'event' && visibleItems.some((item) => item.id === id || item.alsoIn?.some((other) => other.id === id) || item.storyCopies?.some((other) => other.id === id && state.items.find((one) => one.id === id)?.kind === item.kind))) return store.selectItem(id, { openMobile: openCover });
  store.openInPlace(id, { isNarrow: openCover });
  focusReader();
}
const onItem = (act) => ({ store, id, event }) => {
  event.stopPropagation();
  store[act](id);
};

export const itemClicks = {
  'select-item': open,
  'open-report': open,
  done: onItem('toggleDone'),
  later: onItem('toggleLater'),
  save: onItem('toggleSave'),
  pin: onItem('togglePin'),
  'add-to-brief': onItem('toggleBriefToday'),
  /** On a phone the actions of a row are behind its dots. */
  'open-tray'({ el, root }) {
    const row = el.closest('.item-card');
    const wasOpen = row.classList.contains('is-trayed');
    root.querySelectorAll('.is-trayed').forEach((other) => other.classList.remove('is-trayed'));
    row.classList.toggle('is-trayed', !wasOpen);
  },
  undo: ({ store }) => store.undo(),
  'dismiss-toast': ({ store }) => store.dismissToast(),
};
