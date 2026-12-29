import { focusSoon } from '../../shared/focusSoon.js';
import { isFromFavourite, sourceFilterForItem } from './sourceFilter.js';
import { focusReader } from '../../frame/focus.js';
import { isNarrow } from '../../shared/widths.js';
import { isCards, isFlow } from './flow/state.js';
import { FOR_YOU_INVITE_PROMPT } from '../../shared/agentFirst.js';
import { stepFlow } from './flow/page.js';
import { distinctAuthorOf, favouriteTargetOf, matchingFavouriteOf, sourceNameOf } from './tiers.js';
import { feedSelectionActions } from './selection.js';
import { ASK_TRENDING, leaveTopic } from './trendingStrip.js';
import { topicActions } from '../brief/topicMore.js';

const toTop = (root) => root.querySelector('.feed-col')?.scrollTo({ top: 0 });
const itemById = (store, id) => store.getState().items.find((entry) => entry.id === id);

export const feedActions = {
  'catch-up': ({ store }) => store.openCatchUp(),
  'catch-up-more': ({ store, el }) => store.expandCatchUp(el.dataset.key),
  'catch-up-done': ({ store, el }) => store.catchUpDone(el.dataset.key),
  'catch-up-fold'({ store, el, root }) {
    const { group } = el.dataset;
    store.foldCatchUp([group], el.getAttribute('aria-expanded') === 'true');
    focusSoon(root, `[data-action="catch-up-fold"][data-group="${CSS.escape(group)}"]`);
  },
  'catch-up-fold-all'({ store, el, root }) {
    store.foldAllCatchUp(el.dataset.on === 'true');
    focusSoon(root, '[data-action="catch-up-fold-all"]');
  },
  'catch-up-next': ({ store, id, event }) => {
    event?.stopPropagation();
    store.catchUpUpNext(id);
  },
  'feed-presentation': ({ store, el }) => {
    if (el.dataset.view === 'list' && isCards(store.getState())) store.setFeedLook('priority');
    store.setFeedPresentation(el.dataset.view);
  },
  ...feedSelectionActions,
  ...topicActions,
  /** Apply the newly sorted order. The selected item stays selected, in view and, for a keyboard, focused. */
  'sorting-update-list'({ store, el, root }) {
    const hadFocus = el === document.activeElement;
    store.updateSortedList(el.dataset.list);
    const list = root.querySelector('[data-part="list"]');
    const row = list?.querySelector('[data-action="select-item"][aria-current="true"]') || list?.querySelector('[data-action="select-item"]');
    row?.scrollIntoView({ block: 'nearest' });
    if (hadFocus) row?.focus({ preventScroll: true });
  },
  'view-next-feed-arrival'({ store }) {
    const state = store.getState();
    store.viewNextFeedArrival({ openMobile: isNarrow() || isCards(state) || isFlow(state) });
    focusReader();
  },
  'show-new-in-feed'({ store, root }) {
    store.showNewInFeed();
    toTop(root);
  },
  'show-topic'({ store, id, root }) {
    store.showTopic(id);
    toTop(root);
    focusSoon(root, '.topic-chip .sf-clear');
  },
  'feed-look': ({ store, el }) => {
    const { look } = el.dataset;
    const state = store.getState();
    if (state.isServerMode && (state.statusFilter !== 'active' || (look === 'stories' && state.section !== 'feed'))) store.setSection('feed');
    store.setFeedLook(look);
  },
  'social-network': ({ store, el }) => store.setSocialNetwork(el.dataset.network),
  'media-kind': ({ store, el }) => store.setMediaKind(el.dataset.kind),
  /** From an item that was overtaken: its show, channel, source or account, newest first. */
  'open-newer'({ store, id, root }) {
    const filter = sourceFilterForItem(itemById(store, id));
    if (!filter) return;
    store.setSection('feed');
    // The person asked for this source: the star does not empty it.
    if (!isFromFavourite(itemById(store, id), store.peek().feed.favourites)) store.setFeedFavouritesOnly(false);
    store.setFeedSource({ ...filter, newestFirst: true });
    toTop(root);
  },
  /** The star beside the filter of the Feed or of Mail, and "Show all" where it leaves nothing. */
  'favourites-only'({ store, el }) {
    const on = el.dataset.on === 'true';
    if (el.dataset.place === 'mail') store.setMailFavouritesOnly(on);
    else if (on || el.hasAttribute('aria-pressed')) store.setFeedFavouritesOnly(on);
    else store.showWholeFeed();
  },
  'clear-feed-source': ({ store }) => store.clearFeedSource(),
  'flow-next': ({ root }) => stepFlow(root.querySelector('.flow'), 1),
  'flow-first': ({ root }) => stepFlow(root.querySelector('.flow'), 0),
  'show-all-of-feed': ({ store, root }) => leaveTopic(store, root),
  'fold-trending'({ store, root }) {
    store.foldTrending(!store.peek().feed.foldsTrending);
    focusSoon(root, '[data-action="fold-trending"]');
  },
  'hide-topic': ({ store, id }) => store.hideTopic(id),
  'show-trending': ({ store }) => store.setTrending(true),
  'refresh-trending': ({ store }) => void store.refreshTrending(),
  'find-new-trending': ({ store }) => void store.findNewTrending(),
  'toggle-trending-more': ({ store }) => store.toggleTrendingMore(),
  'ask-trending': ({ store }) => store.openAsk(undefined, { isNew: true, draft: ASK_TRENDING }),
  'dismiss-trending-notice': ({ store }) => store.dismissTrendingNotice(),
  'star-source'({ store, el, id }) {
    const explicit = el?.dataset?.name;
    const item = itemById(store, id);
    const name = explicit || matchingFavouriteOf(item, store.peek().feed?.favourites) || favouriteTargetOf(item) || sourceNameOf(item);
    if (name) void store.toggleFavourite(name);
  },
  'star-author'({ store, el, id }) {
    const explicit = el?.dataset?.name;
    const name = explicit || distinctAuthorOf(itemById(store, id));
    if (name) void store.toggleFavourite(name);
  },
  'manage-favourites': ({ store }) => store.openManageFavourites(),
  'edit-favourites': ({ store }) => store.toggleEditFavourites(),
  'remove-favourite': ({ store, id }) => {
    if (id) void store.toggleFavourite(id, false);
  },
  'expand-run': ({ store, id }) => store.toggleFeedRun(id),
  'toggle-more-group': ({ store, id }) => store.toggleMoreGroup(id),
  'for-you-tell-agent': ({ store }) => store.openAsk(undefined, { isNew: true, draft: FOR_YOU_INVITE_PROMPT }),
};

export const feedForms = {
  'favourites-add-form'({ store, form }) {
    const input = form.querySelector('#favourite-name-input');
    const name = input?.value?.trim();
    if (!name) return;
    void store.toggleFavourite(name, true);
    if (input) input.value = '';
  },
};
